import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { moduleParts, compose, object, type Binding, type Context, type Json, type Load, type Quotas } from "@just-run/contracts";
import { nested } from "@just-run/contracts/slots";
import { preflight, preflightWithWarnings } from "@just-run/schema/preflight";
import { expandRequest, prepareRequest } from "@just-run/dsl/request";
import { executeBatch, type DeclaredBinding } from "@just-run/execution";
import { rejectRelations } from "@just-run/execution/policy";
import { loadModule } from "./modules.ts";
import { readDocument } from "@just-run/dsl/document";
import { deployment } from "./deployment.ts";
import { readActions, type ActionSource } from "@just-run/declarations/manifest";
import { checkRuntime, currentRuntime } from "@just-run/sources/release";
import {
  actionDeclaration, candidates, findAction, once, openScope, reuse,
  type Action, type Completed, type Match, type Options, type Opened, type ActionInput,
  type Scope as DiscoveryScope, type Traversal as DiscoveryTraversal,
} from "@just-run/declarations/resolution";

type CompositionSource = string | { file: string; request: ReturnType<typeof expandRequest>; load?: Load; limits?: Quotas };

// 输入是一个局部只读动作。槽位由运行时按需取值，不在请求文本中替换数据。
export async function runComposition(
  source: CompositionSource, input: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "",
): Promise<Json> {
  const local = new Map(registry);
  const snapshot = structuredClone(input);
  local.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  // 只允许按组合声明处的环境补绑。冻结的托管计划没有加载器，不能借上层项目扩展授权。
  const { file, request, load, limits } = typeof source === "string"
    ? { file: source, request: expandRequest(await readDocument(source), local) } : source;
  const { kind, tasks, schedule } = request;
  rejectRelations(schedule, file + " 组合内部");
  const run = ctx?.[compose];
  if (ctx && !run) throw new Error(file + "：当前运行时不支持嵌套组合");
  const rows = run ? await run(tasks, local, schedule, prefix, load)
    : await executeBatch({ registry: local, limits, load, request });
  return kind === "run" ? rows[0].result : rows;
}

type Trail = { parents: string[]; requests: string[] };
type LoadedBinding = DeclaredBinding & {
  hosted?: true;
  asDefault?: (name: string) => LoadedBinding;
  onTrail?: (from: Trail, to: Trail) => LoadedBinding;
};
type Plan = {
  prepare: (trail: Trail) => { source: CompositionSource; registry: Map<string, LoadedBinding> };
  previewCallbacks?: Binding["previewCallbacks"];
};

type Traversal = DiscoveryTraversal & { plans?: Map<string, Completed<Plan>> };
type Scope = DiscoveryScope & {
  retries: Map<string, string>;
  services?: ReturnType<typeof deployment>;
  localOnly?: true;
};

export function readRoutes(file: string, raw?: Json) {
  return readActions(file, raw, ["deployment"]);
}

function newScope(): Scope {
  return { read: readActions, dependencies: new Map(), retries: new Map() };
}

// 只有同一入口再次返回同一求值错误才视为 Node 缓存命中。
// 不同模块可能抛出同一个错误对象，不能因此重放另一个入口的首次初始化。
const seenFailures = new WeakMap<Error, Set<string>>();

// 每个打开的环境持有自己的进行中及已完成绑定。请求、实参和执行结果不进表。
export function createLoader(definition: ActionSource, { version }: { version?: string } = {}) {
  return actionLoader(definition, version).load;
}

// 只允许本地执行的入口不能忽略部署并改用同名模块。组合换用声明处的清单时仍沿用这项约束。
export async function openLocalActions(file: string) {
  const owner = await readRoutes(file);
  const actions = actionLoader(owner, undefined, { ...newScope(), read: readRoutes, localOnly: true });
  return {
    load: actions.load, limits: owner.limits,
    request: (raw: Json) => resolveRequest(owner, raw, actions, {}),
  };
}

// 每次打开只持有一份依赖表和一组部署连接。命令、请求与嵌入入口都从这里取得绑定。
export function openActions(owner: ActionSource, version?: string) {
  const services = deployment(owner);
  const scope = { ...newScope(), services };
  const actions = actionLoader(owner, version, scope);
  const { load } = actions;
  return {
    load, limits: owner.limits, close: services.close,
    hosted: (name: string) => services.route(name) !== undefined,
    call: services.call.bind(undefined, load),
    submit: services.submit.bind(undefined, load),
    request: (raw: Json) => resolveRequest(owner, raw, actions, {}),
    async submitRequest(raw: Json, id?: string) {
      const { request } = await resolveRequest(owner, raw, actions, {}, { submit: services });
      const [task] = request.tasks;
      return services.submit(load, task.action, task.input, { id });
    },
    composition: (file: string, input: Json) => runLocalComposition(file, owner, input, { version, scope }),
  };
}

function childCalls(name: string, binding: LoadedBinding, input: Json) {
  const calls = nested(binding, input);
  if (binding.hosted && calls.size) throw new Error("$" + name + "：托管动作不能转交本地槽位调用，请部署整个组合");
  return calls.values();
}

function requireLocal(owner: ActionSource, name: string) {
  const routes = owner.doc.deployment;
  if (routes === undefined) return;
  if (!object(routes)) throw new Error(owner.file + " deployment：需要按动作名绑定的对象");
  if (Object.hasOwn(routes, name)) throw new Error(owner.file + "：仅支持本地动作：" + name);
}

function actionLoader(
  definition: ActionSource, version?: string,
  scope = newScope(), { trail, prepared }: { trail?: Trail; prepared?: Map<string, LoadedBinding> } = {},
) {
  const initialHost = currentRuntime();
  checkRuntime(definition.runtime, definition.file);
  const bindings = new Map<string, Promise<LoadedBinding | undefined>>();
  function resolve(name: string, walk: Traversal) {
    // 清单选源可复用，组合预绑定和正在加载的绑定都只对各自的宿主版本有效。
    const host = currentRuntime();
    const ready = host === initialHost ? prepared?.get(name) : undefined;
    if (ready) return ready;
    const key = (host ?? "") + "\0" + name;
    return once(bindings, key, async () => {
      if (host !== initialHost) checkRuntime(definition.runtime, definition.file);
      if (scope.localOnly) requireLocal(definition, name);
      const services = scope.services;
      const target = services?.owner === definition ? services.route(name) : undefined;
      const opened = await openScope(definition, trail?.parents ?? [], walk, scope, version);
      const selected = await findAction(opened, name);
      if (target && services) {
        if (!selected) throw new Error(definition.file + " deployment." + name + "：找不到项目动作");
        if ("unavailable" in selected) throw selected.error;
        return services.bind(target, selected.settings, selected.at);
      }
      // 依赖别名（含默认动作）只在消费方有效，提供方按实际导出名声明部署。
      if (scope.localOnly && selected && !("unavailable" in selected) && selected.opened.definition !== definition) {
        requireLocal(selected.opened.definition, selected.name);
      }
      if (selected) return bindSelected(selected, scope, trail?.requests);
    });
  }
  async function load(action: string, input: Json) {
    const registry = new Map<string, LoadedBinding>();
    const walk: Traversal = {};
    async function bind(name: string, value?: Json) {
      if (trail && name === "input") return; // 当前组合已注入本次输入。
      const binding = registry.get(name) ?? await resolve(name, walk);
      if (!binding) {
        if (scope.services) throw new Error(definition.file + " $" + name + "：未绑定实例");
        return; // 不执行的声明检查由统一预检报告位置。
      }
      registry.set(name, binding);
      if (value === undefined || (!binding.slots && !binding.callbacks)) return;
      for (const call of childCalls(name, binding, value)) {
        await bind(call.action, call.callback ? undefined : call.input);
      }
    }
    await bind(action, input);
    return registry;
  }
  return { resolve, load };
}

// 未取得动作声明前，不能猜测其输入里的 $ 键是不是调用。每次只补齐新出现的一层。
export function prepareLocalRequest(owner: ActionSource, raw: Json, version?: string) {
  return resolveRequest(owner, raw, actionLoader(owner, version), {});
}

async function resolveRequest(
  owner: ActionSource, raw: Json, actions: ReturnType<typeof actionLoader>, walk: Traversal,
  { trail, submit }: { trail?: Trail; submit?: ReturnType<typeof deployment> } = {},
) {
  const { resolve, load } = actions;
  const registry = new Map<string, LoadedBinding>();
  if (trail) registry.set("input", { version: "local", readOnly: true, plugin: { default: () => null } });
  // 展开后才能识别有效槽位。在下一层导入模块前，拒绝跨越托管边界的本地调用。
  function checkTransfer(name: string, input: Json) {
    const binding = registry.get(name);
    if (!binding?.slots && !binding?.callbacks) return;
    for (const call of childCalls(name, binding, input)) {
      if (!call.callback) checkTransfer(call.action, call.input);
    }
  }
  let hasHostedSlots = false;
  const expand = prepareRequest(raw, { deferUnknown: true });
  for (;;) {
    const request = expand(registry);
    if (trail) rejectRelations(request.schedule, trail.requests.at(-1) + " 组合内部");
    // 首轮只识别外层目标，不为不支持的批次、调度或本地动作加载实现。
    if (submit && !registry.size) {
      if (request.kind !== "run" || request.schedule) throw new Error("--submit 只接受单项 run，批次和调度请用 batch submit");
      submit.requireRoute(request.tasks[0].action);
    }
    if (hasHostedSlots) for (const task of request.tasks) checkTransfer(task.action, task.input);
    if (!request.pending) return { registry, request, limits: owner.limits, load };
    for (const name of request.pending) {
      const binding = await resolve(name, walk);
      if (!binding) throw new Error(owner.file + " $" + name + "：未绑定实例");
      registry.set(name, binding);
      if (binding.hosted && (binding.slots || binding.callbacks)) hasHostedSlots = true;
    }
  }
}

type CompositionOptions = { version?: string; scope?: Scope };

async function resolveComposition(
  file: string, owner: ActionSource, trail: Trail, walk: Traversal, { version, scope }: CompositionOptions,
) {
  const actions = actionLoader(owner, version, scope, { trail });
  const { registry, request, load, limits } = await resolveRequest(owner, await readDocument(file), actions, walk, { trail });
  return { registry, source: { file, request, load, limits } };
}

async function planComposition(
  file: string, owner: ActionSource, path: Trail, walk: Traversal,
  { version, scope = newScope() }: CompositionOptions,
): Promise<Plan> {
  const { parents, requests } = path;
  if (requests.includes(file)) throw new Error(file + "：组合循环引用");
  const key = JSON.stringify([owner.file, version, file]);
  return reuse(walk, walk.plans ??= new Map(), key, [...parents, ...requests], async next => {
    next.files?.add(file);
    const trail = { parents, requests: [...requests, file] };
    const { source, registry } = await resolveComposition(file, owner, trail, next, { version, scope });
    // 即使组合被放在未取用的槽位里，直接调用与已知契约也要通过检查。
    preflight(source.request.tasks, registry);
    let warnings: ReturnType<typeof preflightWithWarnings> | null = null;
    return {
      previewCallbacks() {
        if (warnings === null) warnings = preflightWithWarnings(source.request.tasks, registry);
        return warnings;
      },
      // 回调实参补绑仍须按实际来路判环；仅执行组合时重绑当前一层。
      prepare(incoming) {
        if (incoming === path) return { source, registry };
        const current = { parents: incoming.parents, requests: [...incoming.requests, file] };
        const local = new Map<string, LoadedBinding>();
        for (const [name, binding] of registry) local.set(name, binding.onTrail?.(trail, current) ?? binding);
        const actions = actionLoader(owner, version, scope, { trail: current, prepared: local });
        return { source: { ...source, load: actions.load }, registry: local };
      },
    };
  });
}

async function runLocalComposition(file: string, owner: ActionSource, input: Json, options: CompositionOptions) {
  const { source, registry } = await resolveComposition(file, owner, { parents: [], requests: [file] }, {}, options);
  return runComposition(source, input, registry);
}

export function runAuthorRequest(owner: ActionSource, request: string, args: string[]) {
  return runLocalComposition(resolve(dirname(owner.file), request), owner, { file: owner.file, args }, {});
}

// 默认动作缩写为依赖别名时补回省略的动作名，组合内部仍与具名调用共用查重范围。
function bindComposition(
  name: string, local: Omit<DeclaredBinding, "plugin">, plan: Plan, trail: Trail, suffix = "",
): LoadedBinding {
  let prepared: ReturnType<Plan["prepare"]> | undefined;
  return {
    ...local,
    previewCallbacks: plan.previewCallbacks,
    asDefault: key => bindComposition(name, local, plan, trail, "." + key + suffix),
    onTrail: (from, to) => bindComposition(name, local, plan, {
      parents: [...to.parents, ...trail.parents.slice(from.parents.length)], requests: to.requests,
    }, suffix),
    plugin: {
      default(input, ctx) {
        prepared ??= plan.prepare(trail);
        return runComposition(prepared.source, input, prepared.registry, ctx, ctx && (ctx.action + suffix).slice(0, -name.length));
      },
    },
  };
}

export async function runRequest(file: string, manifest: string, input: Json, version?: string) {
  const env = openActions(await readRoutes(manifest), version);
  try {
    return await env.composition(file, input);
  } finally {
    await env.close();
  }
}

export async function loadActions(source: ActionInput, options: Options = {}): Promise<{
  registry: Map<string, Binding>; limits?: Quotas;
}> {
  const opened = await openScope(source, [], {}, { read: readActions, dependencies: new Map() }, options.version);
  const { target } = options;
  const { limits, runtime, file } = opened.definition;
  checkRuntime(runtime, file);
  if (target === undefined) return { registry: await loadAll(opened), limits };
  const registry = new Map<string, LoadedBinding>();
  const selected = await findAction(opened, target);
  if (selected) registry.set(target, await bindSelected(selected));
  return { registry, limits };
}

// 完整运行表保留每层私有绑定供组合使用。跨层只拷贝直接提供方声明的公开动作。
async function loadAll(opened: Opened) {
  const { definition: owner, chain, walk, scope } = opened;
  const registry = new Map<string, LoadedBinding>();
  const missing = new Set<string>();
  const conflict = (name: string) => new Error(owner.file + "：最终名称冲突 " + name);
  function register(name: string, binding: LoadedBinding) {
    if (registry.has(name)) throw conflict(name);
    registry.set(name, binding);
  }
  for (const alias of Object.keys(owner.plugins)) {
    if (!owner.refs[alias]) {
      register(alias, await bindAction(await actionDeclaration(opened, alias, "plugins"), { registry }));
      continue;
    }
    const found = await opened.dependency(alias);
    if (!found) {
      missing.add(alias);
      continue;
    }
    const provider = found.definition;
    checkRuntime(provider.runtime, provider.file);
    const child = await loadAll(await openScope(provider, chain, walk, scope));
    for (const name of Object.keys(provider.actions)) {
      const binding = child.get(name)!;
      register(alias + "." + name, binding);
      if (name === provider.defaultAction) register(alias, binding.asDefault?.(name) ?? binding);
    }
  }
  for (const name of Object.keys(owner.actions)) {
    register(name, await bindAction(await actionDeclaration(opened, name, "exports.actions"), { registry }));
  }
  // 缺席的包不产生条目，但其别名仍占位，不能因声明顺序不同让同名动作接管。
  if (missing.size) for (const name of registry.keys()) {
    for (const alias of candidates(owner.refs, name)) if (missing.has(alias)) throw conflict(name);
  }
  return registry;
}

async function bindSelected(selected: Match, scope?: Scope, requests?: string[]): Promise<LoadedBinding> {
  if ("unavailable" in selected) {
    const { unavailable, error } = selected;
    return { version: "unavailable", unavailable, plugin: { default: () => { throw error; } } };
  }
  const binding = await bindAction(selected, { scope, requests });
  return selected.asDefault ? binding.asDefault?.(selected.name) ?? binding : binding;
}

async function bindAction(
  { opened, name, at, module, settings, spec, group }: Action,
  options: { registry: Map<string, LoadedBinding> } | { scope?: Scope; requests?: string[] },
): Promise<LoadedBinding> {
  if (spec.hosted) throw new Error(at + "：动作要求托管，缺少 deployment 绑定");
  const { identity, parents, definition: owner, version, walk } = opened;
  const environment = "scope" in options ? options.scope : undefined;
  const { file } = owner;
  const base = dirname(file);
  const local = { ...settings, declaration: JSON.stringify([identity, group, name]) };
  if (!module) {
    const { nativePlugin } = await import("@just-run/native-process/binding");
    return { ...local, plugin: nativePlugin(file, spec) };
  }
  if (/\.ya?ml$/i.test(module)) {
    const request = resolve(base, module);
    const trail = { parents, requests: "requests" in options ? options.requests ?? [] : [] };
    const plan = "registry" in options ? { prepare: () => ({ source: request, registry: options.registry }) }
      : await planComposition(request, owner, trail, walk, { version, scope: environment });
    return bindComposition(name, local, plan, trail);
  }
  // Node 会缓存求值失败的 ESM。仅失败过的入口重试时使用新 URL，成功路径沿用原模块身份。
  const entry = moduleParts(module, at);
  const load = async (retry?: string): Promise<Binding> => {
    try {
      return await loadModule(entry, base, at, local, undefined, name, retry);
    } catch (error) {
      if (!environment) throw error;
      const next = randomUUID();
      environment.retries.set(at, next);
      if (!retry && error instanceof Error && error.cause instanceof Error) {
        const file = resolve(base, entry.path);
        const failed = seenFailures.get(error.cause) ?? new Set<string>();
        if (failed.has(file)) return load(next);
        failed.add(file);
        seenFailures.set(error.cause, failed);
      }
      throw error;
    }
  };
  return load(environment?.retries.get(at));
}
