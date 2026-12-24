import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { projectCommands, type CommandImports, type CommandTree } from "../plugins/cli/mounts.ts";
import { runCommand } from "../plugins/cli/tree.ts";
import type { SettingsSource } from "../plugins/declarations/settings.ts";
import { commandFragment } from "../plugins/dsl/index.ts";
import { nested, OptionalPackageMissing, preflight, preflightWithWarnings } from "./bindings.ts";
import { selectCommands } from "./command-selection.ts";
import { bindingOptions, checkName, entryInfo, loadModule, moduleParts, readDocument, text } from "./config.ts";
import { deployment, executeAction, executeBatch } from "./entrypoints.ts";
import { findProjectSource, type ResolvedProject } from "./install.ts";
import { checkRuntime, isPackageRef, projectRef, sameLocation, type Pins, type ProjectRef } from "./install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { compose, object, type Binding, type Context, type Json, type Load, type MissingOptionalPackage, type Quotas } from "./model.ts";
import { rejectRelations } from "./relations.ts";
import { expandRequest, prepareRequest } from "./request.ts";
import type { DeclaredBinding } from "./runtime.ts";
import { commandTarget, runAction } from "./structured.ts";
import { terminalMode } from "./terminal.ts";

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

export type Entry = {
  name: string;
  version: string;
  project: string;
  description: string;
  example?: Json;
  examples?: Json[];
  declaredName?: string;
  defaultAction?: string;
  defaultCli?: string;
  help?: string;
} & (
  | { kind: "cli"; entry: string; manifest: string; exportName?: string; terminal?: boolean; settings?: SettingsSource }
    & (CommandTree | { tree?: never; targets?: never })
  | { kind: "action"; entry?: never; manifest?: never; settings?: SettingsSource } & Omit<Binding, "plugin">
);

type Options = { dev?: boolean; version?: string; target?: string };
type ProjectSource = string | ProjectDefinition;
type Trail = { parents: string[]; requests: string[] };
type ProjectBinding = DeclaredBinding & {
  hosted?: true;
  asDefault?: (name: string) => ProjectBinding;
  onTrail?: (from: Trail, to: Trail) => ProjectBinding;
};
type Project = {
  registry: Map<string, ProjectBinding>; limits?: Quotas; entries: Entry[];
  selected?: Selected;
  expand: ReturnType<typeof projectCommands>["expand"];
};
type Plan = {
  prepare: (trail: Trail) => { source: CompositionSource; registry: Map<string, ProjectBinding> };
  previewCallbacks?: Binding["previewCallbacks"];
};

// 一轮查找只共享已完成的子图。另一条路径的祖先可能藏在子图内部，
// 命中时先排除这种交集；有交集则沿原路径重走，保留实际判环位置和诊断。
type Completed<T> = { value: T; files: Set<string>; doc?: Json };
type Traversal = {
  listings?: Map<string, Completed<Project>>;
  plans?: Map<string, Completed<Plan>>;
  files?: Set<string>;
};

async function reuse<T>(
  walk: Traversal, cache: Map<string, Completed<T>>, key: string, ancestors: string[],
  prepare: (next: Traversal) => Promise<T>, condition?: { doc: Json; keep: (value: T) => boolean },
): Promise<T> {
  const cached = cache.get(key);
  let result: Completed<T>;
  if (cached && (!condition || isDeepStrictEqual(cached.doc, condition.doc))
    && !ancestors.some(file => cached.files.has(file))) {
    result = cached;
  } else {
    const files = new Set<string>();
    const value = await prepare({ ...walk, files });
    result = { value, files, doc: condition?.doc };
    if (!condition || condition.keep(value)) cache.set(key, result);
  }
  if (walk.files) for (const file of result.files) walk.files.add(file);
  return result.value;
}

async function readDependency(file: string, name: string, ref: ProjectRef, version?: string) {
  const source = await findProjectSource(file, name, ref, version);
  if (!source) return undefined;
  return { source, definition: await readProjectDefinition(source.file, source.doc) };
}

function missingOptionalPackage(alias: string, ref: ProjectRef, at: string): MissingOptionalPackage {
  if (!isPackageRef(ref) || !ref.optional) throw new Error(at + "：无法定位必需依赖 " + alias);
  return { alias, package: ref.package };
}

function scopedDependency(cache: Scope["dependencies"], file: string, alias: string, ref: ProjectRef, version?: string) {
  return once(cache, JSON.stringify([file, alias, version]), () => readDependency(file, alias, ref, version));
}

type Scope = {
  dependencies: Map<string, ReturnType<typeof readDependency>>;
  retries: Map<string, string>;
  services?: ReturnType<typeof deployment>;
};

function newScope(): Scope {
  return { dependencies: new Map(), retries: new Map() };
}

// 只有同一入口再次返回同一求值错误才视为 Node 缓存命中。
// 不同模块可能抛出同一个错误对象，不能因此重放另一个入口的首次初始化。
const seenFailures = new WeakMap<Error, Set<string>>();

// 在开始异步工作时占位。保留成功的结果，不让暂时失败或任意未命中名称占用缓存。
function once<T>(cache: Map<string, Promise<T>>, name: string, load: () => Promise<T>): Promise<T> {
  const prior = cache.get(name);
  if (prior) return prior;
  const pending = load();
  cache.set(name, pending);
  pending.then(value => {
    if (value === undefined) cache.delete(name);
  }, () => cache.delete(name));
  return pending;
}

// 每个打开的环境持有自己的进行中及已完成绑定。请求、实参和执行结果不进表。
export function projectLoader(definition: ProjectDefinition, { version }: { version?: string } = {}) {
  return projectActions(definition, version).load;
}

// 每次打开只持有一份依赖表和一组部署连接。命令、请求与嵌入入口都从这里取得绑定。
export function projectExecution(owner: ProjectDefinition, version?: string) {
  const services = deployment(owner);
  const scope = { ...newScope(), services };
  const actions = projectActions(owner, version, scope);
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
    composition: (file: string, input: Json) => runProjectComposition(file, owner, input, { version, scope }),
  };
}

function childCalls(name: string, binding: ProjectBinding, input: Json) {
  const calls = nested(binding, input);
  if (binding.hosted && calls.size) throw new Error("$" + name + "：托管动作不能转交本地槽位调用，请部署整个组合");
  return calls.values();
}

function projectActions(
  definition: ProjectDefinition, version?: string,
  scope = newScope(), { trail, prepared, dev }: { trail?: Trail; prepared?: Map<string, ProjectBinding>; dev?: boolean } = {},
) {
  checkRuntime(definition.doc.runtime, definition.file);
  const bindings = new Map<string, Promise<ProjectBinding | undefined>>();
  function resolve(name: string, walk: Traversal) {
    const ready = prepared?.get(name);
    if (ready) return ready;
    return once(bindings, name, async () => {
      const services = scope.services;
      const target = services?.owner === definition ? services.route(name) : undefined;
      const loaded = await project(definition, target ? "select" : "load", trail?.parents ?? [], {
        version, target: name, scope, requests: trail?.requests, dev,
      }, walk);
      if (target && services) {
        const selected = loaded.selected;
        if (!selected) throw new Error(definition.file + " deployment." + name + "：找不到项目动作");
        return services.bind(target, selected.settings, selected.at);
      }
      return loaded.registry.get(name);
    });
  }
  async function load(action: string, input: Json) {
    const registry = new Map<string, ProjectBinding>();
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
export function loadProjectRequest(owner: ProjectDefinition, raw: Json, version?: string) {
  return resolveRequest(owner, raw, projectActions(owner, version), {});
}

async function resolveRequest(
  owner: ProjectDefinition, raw: Json, actions: ReturnType<typeof projectActions>, walk: Traversal,
  { trail, submit }: { trail?: Trail; submit?: ReturnType<typeof deployment> } = {},
) {
  const { resolve, load } = actions;
  const registry = new Map<string, ProjectBinding>();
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

type CompositionOptions = { version?: string; scope?: Scope; dev?: boolean };

async function resolveComposition(
  file: string, owner: ProjectDefinition, trail: Trail, walk: Traversal, { version, scope, dev }: CompositionOptions,
) {
  const actions = projectActions(owner, version, scope, { trail, dev });
  const { registry, request, load, limits } = await resolveRequest(owner, await readDocument(file), actions, walk, { trail });
  return { registry, source: { file, request, load, limits } };
}

async function planComposition(
  file: string, owner: ProjectDefinition, path: Trail, walk: Traversal,
  { version, scope = newScope(), dev }: CompositionOptions,
): Promise<Plan> {
  const { parents, requests } = path;
  if (requests.includes(file)) throw new Error(file + "：组合循环引用");
  const key = JSON.stringify([owner.file, version, file, dev]);
  return reuse(walk, walk.plans ??= new Map(), key, [...parents, ...requests], async next => {
    next.files?.add(file);
    const trail = { parents, requests: [...requests, file] };
    const { source, registry } = await resolveComposition(file, owner, trail, next, { version, scope, dev });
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
        const local = new Map<string, ProjectBinding>();
        for (const [name, binding] of registry) local.set(name, binding.onTrail?.(trail, current) ?? binding);
        const actions = projectActions(owner, version, scope, { trail: current, prepared: local, dev });
        return { source: { ...source, load: actions.load }, registry: local };
      },
    };
  });
}

async function runProjectComposition(file: string, owner: ProjectDefinition, input: Json, options: CompositionOptions) {
  const { source, registry } = await resolveComposition(file, owner, { parents: [], requests: [file] }, {}, options);
  return runComposition(source, input, registry);
}

export function runAuthorRequest(owner: ProjectDefinition, request: string, args: string[]) {
  // 仅作者请求本身有开发绑定；进入一个动作的组合时按该动作的清单重新解析。
  return runProjectComposition(resolve(dirname(owner.file), request), owner, { file: owner.file, args }, { dev: true });
}

// 多层默认导出可能将 left.lib.route 缩写为 left。补齐省略的部分，
// 确保组合内部仍以 left.lib. 查重，与具名调用一致、与其他别名隔离。
function bindComposition(
  name: string, local: Omit<DeclaredBinding, "plugin">, plan: Plan, trail: Trail, suffix = "",
): ProjectBinding {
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

export async function runProjectRequest(file: string, manifest: string, input: Json, version?: string) {
  const env = projectExecution(await readProjectDefinition(manifest), version);
  try {
    return await env.composition(file, input);
  } finally {
    await env.close();
  }
}

// 分派完成前不加载业务模块。依赖转导只改命令名，目标仍相对声明它的清单解析。
export async function runStructuredCommand(
  cli: Extract<Entry, { kind: "cli" }>, args: string[], { invocation = cli.name, version: selection }: {
    invocation?: string; version?: string;
  } = {},
) {
  return runCommand(cli.name, cli.tree, args, async (key, input, context) => {
    const binding = cli.targets?.get(key);
    if (!binding) throw new Error(cli.manifest + "：缺少命令绑定 " + cli.name);
    const { manifest, target, version } = binding;
    const base = dirname(manifest);
    const command = { ...context, commandDir: base };
    const at = manifest + " " + cli.name;
    const ref = commandTarget(target, at);
    if (ref.kind === "module") {
      const module = await loadModule(ref, base, at, { version });
      return runAction(cli.name, input, new Map([[cli.name, module]]), undefined, command);
    }
    const selected = sameLocation(manifest, cli.manifest) ? selection : undefined;
    if (ref.kind === "request") return runProjectRequest(resolve(base, ref.path), manifest, input, selected);
    const env = projectExecution(await readProjectDefinition(manifest), selected);
    try {
      return await executeAction(env, ref.action, input, command);
    } finally {
      await env.close();
    }
  }, invocation);
}

export async function loadProject(source: ProjectSource, options: Options = {}): Promise<{
  registry: Map<string, Binding>; limits?: Quotas;
}> {
  const { registry, limits } = await project(source, "load", [], options);
  return { registry, limits };
}

export async function listProject(file: ProjectSource, version?: string, target?: string, kind?: Entry["kind"]): Promise<Entry[]> {
  const { entries } = await project(file, "list", [], { version, target, kind });
  // 构建和转导都保留原模板，只有展示时才知道调用方的入口。
  return entries;
}

// 设置发现需要直接依赖和经公开入口转导的提供方；整个查询共用一轮选版。
export async function listProjectSettings(owner: ProjectDefinition, { globalCommands }: { globalCommands: boolean }) {
  const scope = newScope();
  const walk: Traversal = {};
  const declarations: { source: SettingsSource; alias?: string }[] = [];
  if (owner.settings) declarations.push({ source: owner.settings });
  const roots: ProjectDefinition[] = globalCommands ? [] : [owner];
  for (const [alias, ref] of Object.entries(owner.refs)) {
    const dependency = await scopedDependency(scope.dependencies, owner.file, alias, ref);
    if (!dependency) continue;
    const { definition } = dependency;
    if (definition.settings) declarations.push({ source: definition.settings, alias });
    if (globalCommands) roots.push(definition);
  }
  const commands: Extract<Entry, { kind: "cli" }>[] = [];
  const actions = new Set<SettingsSource>();
  for (const root of roots) {
    for (const item of (await project(root, "list", [], { kind: "cli", scope }, walk)).entries) {
      if (item.kind === "cli") commands.push(item);
    }
    if (root.doc.exports === undefined) {
      // 转导动作所需的来源和可见性仍由项目加载器判断，不准备动作调用契约。
      for (const item of (await project(root, "list", [], { kind: "action", scope, settingsOnly: true }, walk)).entries) {
        if (item.kind === "action" && item.settings) actions.add(item.settings);
      }
    }
  }
  for (const source of actions) declarations.push({ source });
  const releases = new Set((await Promise.all(scope.dependencies.values())).flatMap(item =>
    item?.source.pin ? [item.source.file] : []));
  return { declarations, commands, releases };
}

// 依赖变更提交前，命令树应看到候选发行入口而非磁盘上的旧锁。
// 尚未恢复的其他依赖可以保留，只有真正挂载它的命令才需要解决缺件。
export async function candidateCommands(owner: ProjectDefinition, pins: Pins) {
  const imports: CommandImports = new Map();
  const parent = await realpath(owner.file);
  const walk: Traversal = {};
  for (const [name, ref] of Object.entries(owner.refs)) {
    const at = owner.file + " plugins." + name;
    const pin = pins[name];
    if (pin) {
      imports.set(name, {
        entries: Object.keys(pin.exports.cli ?? {}).map(name => ({ name })),
        internal(pointer) { throw new Error(at + "：没有可供引用的源码声明 " + pointer); },
      });
      continue;
    }
    try {
      const dependency = await readDependency(owner.file, name, ref);
      if (!dependency) {
        imports.set(name, { error: new OptionalPackageMissing(at, missingOptionalPackage(name, ref, at)) });
        continue;
      }
      const { source, definition } = dependency;
      const child = await project(definition, "list", [parent], {}, walk);
      imports.set(name, commandImport(source, child, at));
    } catch (error) {
      imports.set(name, { error });
    }
  }
  return projectCommands(owner, imports).declarations();
}

function commandImport(
  source: ResolvedProject, child: Project, at: string, fragments = new Map<string, Json>(),
) {
  return {
    entries: child.entries.filter(item => item.kind === "cli"),
    internal(pointer: string) {
      if (!source.doc) throw new Error(at + "：没有可供引用的源码声明 " + pointer);
      // 定向查询已展开过所选片段；全量枚举则在首次挂载时展开。
      let fragment = fragments.get(pointer);
      if (fragment === undefined) {
        fragment = commandFragment(source.doc, pointer, source.file);
        fragments.set(pointer, fragment);
      }
      const { spec, targets, settings } = child.expand(pointer, fragment);
      return { name: pointer, tree: spec, targets, settings };
    },
  };
}

export async function commandTree(project: ProjectDefinition, name: string) {
  const entries = await listProject(project, undefined, name, "cli");
  const command = entries.find(entry => entry.kind === "cli" && entry.name === name);
  if (command?.kind !== "cli" || !command.tree) {
    const at = project.defaultCli === name ? " defaultCli" : " exports.cli";
    throw new Error(project.file + at + "：" + name + " 需要是已导出的命令树");
  }
  return command;
}

function selectVersion(projects: string[], file: string, selection: string) {
  const split = selection.lastIndexOf("@");
  const alias = split < 0 ? (projects.length === 1 ? projects[0] : undefined) : selection.slice(0, split);
  const version = selection.slice(split + 1);
  if (!alias || !projects.includes(alias) || !version) {
    throw new Error(file + "：请用 --version 别名@版本 指定一个项目依赖");
  }
  return { alias, version };
}

// 名字本身也可以含点。检查每个实际声明的候选，不能只取最长前缀。
function candidates(table: ProjectDefinition["plugins"], targets?: Set<string>) {
  if (!targets) return Object.keys(table);
  const result = new Set<string>();
  for (const name of targets) {
    for (let i = name.indexOf("."); i !== -1; i = name.indexOf(".", i + 1)) {
      const prefix = name.slice(0, i);
      if (Object.hasOwn(table, prefix)) result.add(prefix);
    }
    if (Object.hasOwn(table, name)) result.add(name);
  }
  return result;
}

// 和本地命令共用逐层选源、默认动作与可见性。托管要先查到声明及签名，
// 待整个组合的来源和依赖核对完毕后才允许 import。
type Selected = {
  owner: ProjectDefinition; name: string; at: string; module?: string;
  settings: Omit<Binding, "plugin">;
};

export async function selectAction(
  owner: ProjectDefinition, target: string, { consumer, version }: { consumer?: string; version?: string } = {},
) {
  const parents = consumer ? [await realpath(consumer)] : [];
  const { selected } = await project(owner, "select", parents, { target, version, publicOnly: !!consumer });
  if (!selected) throw new Error(owner.file + "：未找到" + (consumer ? "公开" : "") + "动作 " + target);
  return selected;
}

type Query = Options & {
  kind?: Entry["kind"]; scope?: Scope; requests?: string[]; publicOnly?: boolean;
  settingsOnly?: boolean;
  commandNames?: Set<string>; fragments?: Map<string, Json>;
  misses?: Map<string, Completed<Project>>;
};
type Mode = "load" | "list" | "select";

async function project(source: ProjectSource, mode: Mode, parents: string[], options: Query, walk: Traversal = {}): Promise<Project> {
  const file = typeof source === "string" ? resolve(source) : source.file;
  if (mode !== "list") {
    // 只在同一次点名的公开依赖间共享未命中。命中仍按各自的别名绑定、判重；
    // 组合内部重新点名时有自己的私有作用域和来路。
    // 已预热的别名和新选源的别名可能持有同路径、同版本的不同声明。
    if (!options.misses || typeof source === "string") return openProject(source, file, mode, parents, options, walk);
    const key = JSON.stringify([file, options.target]);
    return reuse(walk, options.misses, key, parents, next => openProject(source, file, mode, parents, options, next),
      { doc: source.doc, keep: child => !child.entries.length && !child.registry.size });
  }
  // 同一清单的点名、整组转导和内部片段可能各自需要不同的依赖。
  const key = JSON.stringify([file, options.version, options.target, options.kind, options.settingsOnly,
    options.commandNames && [...options.commandNames], options.fragments && [...options.fragments.keys()]]);
  return reuse(walk, walk.listings ??= new Map(), key, parents, next => openProject(source, file, mode, parents, options, next));
}

// 每个声明文件有自己的运行表。向上层只传公开条目，组合闭包仍使用声明处的表。
async function openProject(
  source: ProjectSource, file: string, mode: Mode, parents: string[], options: Query, walk: Traversal,
): Promise<Project> {
  const identity = await realpath(file);
  walk.files?.add(identity);
  const chain = [...parents, identity];
  if (parents.includes(identity)) throw new Error("项目循环依赖：" + chain.join(" -> "));
  const definition = typeof source === "string" ? await readProjectDefinition(file) : source;
  const { doc, name: projectName, version, limits, refs } = definition;
  checkRuntime(doc.runtime, file);
  const base = dirname(file);
  const selection = options.version === undefined ? undefined : selectVersion(Object.keys(refs), file, options.version);
  const { target, scope: environment } = options;
  const misses = options.misses ?? (mode !== "list" && target !== undefined ? new Map<string, Completed<Project>>() : undefined);
  let selected: Selected | undefined;
  const registry = new Map<string, ProjectBinding>();
  const dev = new Map<string, ProjectBinding>();
  const entries: Entry[] = [];
  const names = new Set<string>();
  const imports: CommandImports = new Map();
  const commandNames = target === undefined ? options.commandNames : new Set([target]);
  const targetedExports = doc.exports !== undefined && (mode === "list"
    ? options.kind === "cli" || target !== undefined
    : target !== undefined && Object.hasOwn(definition.actions, target));
  // 未指定种类时，无 exports 的项目还要查同名动作，沿普通别名路径处理。
  const query = mode === "list" && (options.kind === "cli" || (targetedExports && options.kind === undefined))
    ? selectCommands(definition, commandNames, options.fragments)
    : undefined;
  const commands = projectCommands(query ? { ...definition, cli: query.cli } : definition, imports);
  const origin = { project: projectName, version, defaultAction: definition.defaultAction, defaultCli: definition.defaultCli };
  const dependencies = environment?.dependencies ?? new Map<string, ReturnType<typeof readDependency>>();

  function dependency(name: string, ref: ProjectRef) {
    // 显式选版只作用于本层；同一别名的挂载和判重共用一次选源。
    const requested = selection?.alias === name ? selection.version : undefined;
    return scopedDependency(dependencies, file, name, ref, requested);
  }

  // 私有入口不出现在列表里，但与本层公开入口共用名称空间。只查可能产生
  // 该最终名称的声明，不把私有动作暴露给上层，也不为判重导入实现。
  async function checkPrivate(name: string, kind: Entry["kind"]) {
    for (const alias of candidates(definition.plugins, new Set([name]))) {
      const ref = refs[alias];
      if (!ref) {
        if (kind !== "action" || name !== alias) continue;
      } else {
        if (kind === "cli" && name === alias) continue;
        const found = await dependency(alias, ref);
        if (found) {
          const { definition: provider } = found;
          const member = name === alias ? provider.defaultAction : name.slice(alias.length + 1);
          if (!member || !(await project(provider, "list", chain, { target: member, kind, scope: environment }, walk)).entries.length) continue;
        } else if (kind !== "action") continue; // 缺席不能让同名动作接管点名，不推断它导出了命令。
      }
      throw new Error(file + "：最终名称冲突 " + name);
    }
  }

  type Visibility = "export" | "private" | "dev";
  function registerName(kind: Entry["kind"], name: string) {
    const key = kind + ":" + name;
    if (names.has(key)) throw new Error(file + "：最终名称冲突 " + name);
    names.add(key);
  }

  function register(item: Entry, scope: Visibility, binding?: Binding) {
    registerName(item.kind, item.name);
    if (scope === "export") entries.push(item);
    if (binding) (scope === "dev" ? dev : registry).set(item.name, binding);
  }

  // 缺席只对点名的动作建立运行记录，不能登记成已存在的公开条目。
  function registerUnavailable(name: string, scope: Visibility, binding: ProjectBinding) {
    registerName("action", name);
    (scope === "dev" ? dev : registry).set(name, binding);
  }

  async function declare(name: string, value: unknown, group: "plugins" | "devPlugins" | "exports.actions") {
    const at = file + " " + group + "." + name;
    if (group !== "plugins") checkName(name, at);
    const spec = typeof value === "string" ? { module: value } : value;
    if (!object(spec)) throw new Error(at + "：需要模块或入口声明");
    const scope = group === "devPlugins" ? "dev" : group === "plugins" && doc.exports !== undefined ? "private" : "export";
    if (options.settingsOnly && scope !== "export") return;
    const ref = group === "plugins" ? refs[name] : group === "devPlugins" ? projectRef(spec, at, "package" in spec) : undefined;
    const mount = group === "plugins" && ref ? query?.imports.get(name) : undefined;
    if (target !== undefined && !mount) {
      // 命令可用本项目私有动作；跨项目只能沿公开别名逐层匹配。
      if ((options.publicOnly || mode === "list") && scope !== "export") return;
      if (target !== name && !(ref && target.startsWith(name + "."))) return;
    }
    if (ref) {
      const found = group === "devPlugins"
        ? await readDependency(file, name, ref) : await dependency(name, ref);
      if (!found) {
        const unavailable = missingOptionalPackage(name, ref, at);
        if (mount || (target !== undefined && mode !== "load")) throw new OptionalPackageMissing(at, unavailable);
        if (target !== undefined) {
          registerUnavailable(target, scope, {
            version: "unavailable", unavailable,
            plugin: { default: () => { throw new OptionalPackageMissing(at, unavailable); } },
          });
        }
        return;
      }
      const { source, definition: provider } = found;
      const childTarget = mount ? undefined : target === name ? provider.defaultAction : target?.slice(name.length + 1);
      if (!mount && target === name && !childTarget) return;
      const fragments = new Map<string, Json>();
      if (mount && source.doc) {
        for (const pointer of mount.pointers) fragments.set(pointer, commandFragment(source.doc, pointer, source.file));
      }
      const child = await project(provider, mode, chain, {
        target: childTarget, kind: mount ? "cli" : target === name ? "action" : options.kind,
        publicOnly: true, scope: environment, requests: options.requests, misses,
        commandNames: mount?.names, fragments, settingsOnly: options.settingsOnly,
      }, walk);
      if (child.selected) selected = child.selected;
      if (mode === "list" && group === "plugins") imports.set(name, commandImport(source, child, at, fragments));
      if (mount && scope !== "export") return;
      if (mode === "load" && target !== undefined && childTarget !== undefined) {
        const binding = child.registry.get(childTarget);
        if (binding?.unavailable) registerUnavailable(target, scope, binding);
      }
      for (const item of child.entries) {
        const binding = item.kind === "action" ? child.registry.get(item.name) : undefined;
        const qualified = name + "." + item.name;
        if (!commandNames || commandNames.has(qualified)) register({ ...item, name: qualified }, scope, binding);
        if (item.kind === "action" && item.name === provider.defaultAction && (target === undefined || target === name)) {
          register({ ...item, name }, scope, binding?.asDefault?.(item.name) ?? binding);
        }
      }
      return;
    }

    const info = { name, declaredName: name, ...origin, ...entryInfo(spec, doc, at) };
    if (spec.hosted !== undefined && typeof spec.hosted !== "boolean") throw new Error(at + ".hosted：需要布尔值");
    if (mode === "load" && spec.hosted) throw new Error(at + "：动作要求托管，缺少 deployment 绑定");
    if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
    const module = "native" in spec ? undefined : text(spec.module, at + ".module");
    if (options.settingsOnly) {
      register({ ...info, kind: "action", settings: definition.settings }, scope);
      return;
    }
    const settings = await bindingOptions(spec, base, at, limits, version);
    let binding: ProjectBinding | undefined;
    if (mode === "select") {
      selected = { owner: definition, name, at, module, settings };
    } else if (mode === "load") {
      const local = { ...settings, declaration: JSON.stringify([identity, group, name]) };
      if (!module) {
        const { nativePlugin } = await import("./native.ts");
        binding = { ...local, plugin: nativePlugin(file, spec) };
      } else if (/\.ya?ml$/i.test(module)) {
        const request = resolve(base, module);
        const trail = { parents, requests: options.requests ?? [] };
        const plan = target === undefined ? { prepare: () => ({ source: request, registry }) }
          : await planComposition(request, definition, trail, walk, { version: options.version, scope: environment });
        binding = bindComposition(name, local, plan, trail);
      } else {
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
        binding = await load(environment?.retries.get(at));
      }
    }
    register({ ...info, ...settings, kind: "action" }, scope, binding);
  }

  for (const group of ["plugins", "devPlugins"] as const) {
    if (group === "devPlugins" && !options.dev) continue;
    const table = definition[group];
    if (group === "plugins" && (targetedExports || query)) {
      for (const name of query?.imports.keys() ?? []) {
        if (Object.hasOwn(refs, name)) await declare(name, table[name], group);
      }
    } else {
      for (const name of candidates(table, commandNames)) await declare(name, table[name], group);
    }
  }
  if (options.kind !== "cli") {
    if (target === undefined) {
      for (const [name, spec] of Object.entries(definition.actions)) await declare(name, spec, "exports.actions");
    } else if (Object.hasOwn(definition.actions, target)) {
      if (targetedExports) await checkPrivate(target, "action");
      await declare(target, definition.actions[target], "exports.actions");
    }
  }
  const { defaultAction } = definition;
  if (options.kind !== "cli" && defaultAction && doc.exports === undefined && (target === undefined || target === defaultAction)
    && !entries.some(item => item.kind === "action" && item.name === defaultAction)
    && !registry.get(defaultAction)?.unavailable) {
    const invalid = new Error(file + " defaultAction：" + defaultAction + " 不是公开动作");
    if (target !== undefined) throw invalid;
    // 批量发现略过缺席的入口；只在默认动作未列出时点名区分缺席和配置错误。
    try {
      await project(definition, "list", parents, { target: defaultAction, kind: "action", scope: environment }, walk);
      throw invalid;
    } catch (error) {
      if (!(error instanceof OptionalPackageMissing)) throw error;
    }
  }
  if (mode === "list" && options.kind !== "action") {
    for (const { name, spec, targets, settings } of commands.declarations()) {
      if (target !== undefined && name !== target) continue;
      const at = file + " exports.cli." + name;
      checkName(name, at);
      if (targetedExports) await checkPrivate(name, "cli");
      const info = { name, declaredName: name, ...origin, kind: "cli" as const, manifest: file, settings, ...entryInfo(spec, doc, at) };
      if (targets) {
        register({ ...info, entry: file, tree: spec, targets }, "export");
      } else {
        if ("native" in spec) throw new Error(at + "：需要命令入口，不能指定 native");
        const module = text(spec.module, at + ".module");
        const terminal = terminalMode(spec.output, module, at);
        register({ ...info, exportName: name, entry: resolve(base, module), terminal: terminal || undefined }, "export");
      }
    }
  }
  // 作者命令另取扩展表；已导出的组合不能借作者命令访问开发依赖。
  return { registry: dev.size ? new Map([...registry, ...dev]) : registry, limits, entries, selected, expand: commands.expand };
}
