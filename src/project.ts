import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { readCommandInput } from "../plugins/cli/file-input.ts";
import { projectCommands, type CommandImports, type CommandTree } from "../plugins/cli/mounts.ts";
import { runCommand } from "../plugins/cli/tree.ts";
import { commandFragment } from "../plugins/dsl/index.ts";
import { nested } from "./bindings.ts";
import { selectCommands } from "./command-selection.ts";
import { bindingOptions, checkName, entryInfo, loadModule, readDocument, text } from "./config.ts";
import { selectProject } from "./install.ts";
import { checkRuntime, projectRef, sameLocation, type Pins, type ProjectRef } from "./install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { compose, object, type Binding, type Context, type Json, type Load, type Quotas } from "./model.ts";
import { expandRequest } from "./request.ts";
import { createRuntime, type DeclaredBinding } from "./runtime.ts";
import { commandTarget, runAction } from "./structured.ts";
import { terminalMode } from "./terminal.ts";

// 输入是一个局部只读动作。槽位由运行时按需取值，不在请求文本中替换数据。
export async function runComposition(
  source: string | { file: string; request: ReturnType<typeof expandRequest>; load?: Load },
  input: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "",
): Promise<Json> {
  const local = new Map(registry);
  const snapshot = structuredClone(input);
  local.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  const file = typeof source === "string" ? source : source.file;
  const { kind, tasks, schedule } = typeof source === "string" ? expandRequest(await readDocument(file), local) : source.request;
  // 只允许按组合声明处的环境补绑。冻结的托管计划没有加载器，不能借上层项目扩展授权。
  const load = typeof source === "string" ? undefined : source.load;
  const run = ctx?.[compose];
  if (ctx && !run) throw new Error(file + "：当前运行时不支持嵌套组合");
  const rows = run ? await run(tasks, local, schedule, prefix, load)
    : await createRuntime(local).run(tasks, file, undefined, schedule, local, load);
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
  | { kind: "cli"; entry: string; manifest: string; exportName?: string; terminal?: boolean } & (CommandTree | { tree?: never; targets?: never })
  | { kind: "action"; entry?: never; manifest?: never } & Omit<Binding, "plugin">
);

type Options = { dev?: boolean; version?: string; target?: string };
type ProjectSource = string | ProjectDefinition;
type ProjectBinding = DeclaredBinding & { asDefault?: (name: string) => ProjectBinding };
type Trail = { parents: string[]; requests: string[] };

async function readDependency(file: string, name: string, ref: ProjectRef, version?: string) {
  const source = await selectProject(file, name, ref, version);
  return { source, definition: await readProjectDefinition(source.file, source.doc) };
}

type Scope = {
  dependencies: Map<string, ReturnType<typeof readDependency>>;
  retries: Map<string, string>;
};

// 重新打开项目也可能取到 Node 缓存的同一个求值错误。只弱记失败对象，
// 不共享环境的绑定、成功结果或权限，也不在首次失败时自动重放初始化。
const seenFailures = new WeakSet<Error>();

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

function projectActions(
  definition: ProjectDefinition, version?: string,
  scope: Scope = { dependencies: new Map(), retries: new Map() }, trail?: Trail,
) {
  checkRuntime(definition.doc.runtime, definition.file);
  const bindings = new Map<string, Promise<Binding | undefined>>();
  function resolve(name: string) {
    return once(bindings, name, async () => {
      const loaded = await project(definition, "load", trail?.parents ?? [], {
        version, target: name, scope, requests: trail?.requests,
      });
      return loaded.registry.get(name);
    });
  }
  async function load(action: string, input: Json) {
    const registry = new Map<string, Binding>();
    async function bind(name: string, value?: Json) {
      if (trail && name === "input") return; // 当前组合已注入本次输入。
      const binding = registry.get(name) ?? await resolve(name);
      if (!binding) return; // 由统一预检报告未绑定的位置。
      registry.set(name, binding);
      if (value === undefined || (!binding.slots && !binding.callbacks)) return;
      for (const call of nested(binding, value).values()) {
        await bind(call.action, call.callback ? undefined : call.input);
      }
    }
    await bind(action, input);
    return registry;
  }
  return { resolve, load };
}

// 未取得动作声明前，不能猜测其输入里的 $ 键是不是调用。每次只补齐新出现的一层。
export async function loadProjectRequest(
  owner: ProjectDefinition, raw: Json, version?: string,
  scope?: Scope, trail?: Trail,
) {
  const { resolve, load } = projectActions(owner, version, scope, trail);
  const registry = new Map<string, Binding>();
  if (trail) registry.set("input", { version: "local", readOnly: true, plugin: { default: () => null } });
  for (;;) {
    const request = expandRequest(raw, registry, { deferUnknown: true });
    if (!request.pending) return { registry, request, limits: owner.limits, load };
    for (const name of request.pending) {
      const binding = await resolve(name);
      if (!binding) throw new Error(owner.file + " $" + name + "：未绑定实例");
      registry.set(name, binding);
    }
  }
}

async function composition(
  file: string, owner: ProjectDefinition, version?: string, scope?: Scope, parents: string[] = [], requests: string[] = [],
) {
  if (requests.includes(file)) throw new Error(file + "：组合循环引用");
  // 组合回到本项目的私有表，但沿用进入它之前的项目链；同项目组合另按请求文件判环。
  const trail = { parents, requests: [...requests, file] };
  const { registry, request, load } = await loadProjectRequest(owner, await readDocument(file), version, scope, trail);
  return { source: { file, request, load }, registry };
}

export async function runProjectRequest(file: string, manifest: string, input: Json, version?: string) {
  const { source, registry } = await composition(file, await readProjectDefinition(manifest), version);
  return runComposition(source, input, registry);
}

// 分派完成前不加载业务模块。依赖转导只改命令名，目标仍相对声明它的清单解析。
export async function runStructuredCommand(
  cli: Extract<Entry, { kind: "cli" }>, args: string[], { invocation = cli.name, version: selection }: {
    invocation?: string; version?: string;
  } = {},
) {
  return runCommand(cli.name, cli.tree, args, async (key, input) => {
    const binding = cli.targets?.get(key);
    if (!binding) throw new Error(cli.manifest + "：缺少命令绑定 " + cli.name);
    const { manifest, target, version } = binding;
    const base = dirname(manifest);
    const at = manifest + " " + cli.name;
    const ref = commandTarget(target, at);
    if (ref.kind === "module") {
      const module = await loadModule(ref, base, at, { version });
      return runAction(cli.name, input, new Map([[cli.name, module]]));
    }
    const selected = sameLocation(manifest, cli.manifest) ? selection : undefined;
    if (ref.kind === "request") return runProjectRequest(resolve(base, ref.path), manifest, input, selected);
    const load = projectLoader(await readProjectDefinition(manifest), { version: selected });
    const registry = await load(ref.action, input);
    return createRuntime(registry).call(ref.action, input, new AbortController().signal, registry, load);
  }, invocation, readCommandInput);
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

// 依赖变更提交前，命令树应看到候选发行入口而非磁盘上的旧锁。
// 尚未恢复的其他依赖可以保留，只有真正挂载它的命令才需要解决缺件。
export async function candidateCommands(owner: ProjectDefinition, pins: Pins) {
  const imports: CommandImports = new Map();
  const parent = await realpath(owner.file);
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
      const source = await selectProject(owner.file, name, ref);
      const child = await project(await readProjectDefinition(source.file, source.doc), "list", [parent], {});
      imports.set(name, commandImport(source, child, at));
    } catch (error) {
      imports.set(name, { error });
    }
  }
  return projectCommands(owner, imports).declarations();
}

function commandImport(
  source: Awaited<ReturnType<typeof selectProject>>, child: Awaited<ReturnType<typeof project>>, at: string,
  fragments?: Map<string, Json>,
) {
  return {
    entries: child.entries.filter(item => item.kind === "cli"),
    internal(pointer: string) {
      if (!source.doc) throw new Error(at + "：没有可供引用的源码声明 " + pointer);
      const { spec, targets } = child.expand(pointer, fragments?.get(pointer) ?? commandFragment(source.doc, pointer, source.file));
      return { name: pointer, tree: spec, targets };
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

export async function selectAction(owner: ProjectDefinition, target: string, consumer?: string) {
  const { selected } = await project(owner, "select", consumer ? [await realpath(consumer)] : [], { target, publicOnly: !!consumer });
  if (!selected) throw new Error(owner.file + "：未找到" + (consumer ? "公开" : "") + "动作 " + target);
  return selected;
}

// 每个声明文件有自己的运行表。向上层只传公开条目，组合闭包仍使用声明处的表。
async function project(source: ProjectSource, mode: "load" | "list" | "select", parents: string[], options: Options & {
  kind?: Entry["kind"]; scope?: Scope; requests?: string[]; publicOnly?: boolean;
  commandNames?: Set<string>; fragments?: Map<string, Json>;
}): Promise<{
  registry: Map<string, ProjectBinding>; limits?: Quotas; entries: Entry[];
  selected?: Selected;
  expand: ReturnType<typeof projectCommands>["expand"];
}> {
  const file = typeof source === "string" ? resolve(source) : source.file;
  const identity = await realpath(file);
  const chain = [...parents, identity];
  if (parents.includes(identity)) throw new Error("项目循环依赖：" + chain.join(" -> "));
  const definition = typeof source === "string" ? await readProjectDefinition(file) : source;
  const { doc, name: projectName, version, limits, refs } = definition;
  checkRuntime(doc.runtime, file);
  const base = dirname(file);
  const selection = options.version === undefined ? undefined : selectVersion(Object.keys(refs), file, options.version);
  const { target, scope: environment } = options;
  let selected: Selected | undefined;
  const registry = new Map<string, ProjectBinding>();
  const dev = new Map<string, ProjectBinding>();
  const entries: Entry[] = [];
  const names = new Set<string>();
  const imports: CommandImports = new Map();
  const commandNames = target === undefined ? options.commandNames : new Set([target]);
  const query = mode === "list" && options.kind !== "action" && (target !== undefined || options.kind === "cli")
    ? selectCommands(definition, commandNames, options.fragments)
    : undefined;
  const commands = projectCommands(query ? { ...definition, cli: query.cli } : definition, imports);
  const origin = { project: projectName, version, defaultAction: definition.defaultAction, defaultCli: definition.defaultCli };
  const targetedExports = doc.exports !== undefined && (mode === "list"
    ? query !== undefined || target !== undefined
    : target !== undefined && Object.hasOwn(definition.actions, target));
  const dependencies = environment?.dependencies ?? new Map<string, ReturnType<typeof readDependency>>();

  function dependency(name: string, ref: ProjectRef) {
    // 显式选版只作用于本层；同一别名的挂载和判重共用一次选源。
    const requested = selection?.alias === name ? selection.version : undefined;
    return once(dependencies, JSON.stringify([file, name, requested]), () => readDependency(file, name, ref, requested));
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
        const { definition: provider } = await dependency(alias, ref);
        const member = name === alias ? provider.defaultAction : name.slice(alias.length + 1);
        if (!member || !(await project(provider, "list", chain, { target: member, kind, scope: environment })).entries.length) continue;
      }
      throw new Error(file + "：最终名称冲突 " + name);
    }
  }

  function register(item: Entry, scope: "export" | "private" | "dev", binding?: Binding) {
    const key = item.kind + ":" + item.name;
    if (names.has(key)) throw new Error(file + "：最终名称冲突 " + item.name);
    names.add(key);
    if (scope === "export") entries.push(item);
    if (binding) (scope === "dev" ? dev : registry).set(item.name, binding);
  }

  async function declare(name: string, value: unknown, group: "plugins" | "devPlugins" | "exports.actions") {
    const at = file + " " + group + "." + name;
    if (group !== "plugins") checkName(name, at);
    const spec = typeof value === "string" ? { module: value } : value;
    if (!object(spec)) throw new Error(at + "：需要模块或入口声明");
    const scope = group === "devPlugins" ? "dev" : group === "plugins" && doc.exports !== undefined ? "private" : "export";
    const ref = group === "plugins" ? refs[name] : group === "devPlugins" ? projectRef(spec, at, "package" in spec) : undefined;
    const mount = group === "plugins" && ref ? query?.imports.get(name) : undefined;
    if (options.kind === "cli" && !mount && (!ref || scope !== "export")) return;
    if (target !== undefined && !mount) {
      // 命令可用本项目私有动作；跨项目只能沿公开别名逐层匹配。
      if ((options.publicOnly || mode === "list") && scope !== "export") return;
      if (target !== name && !(ref && target.startsWith(name + "."))) return;
      if (options.kind === "cli" && target === name) return;
    }
    if (ref) {
      const { source, definition: provider } = group === "devPlugins"
        ? await readDependency(file, name, ref) : await dependency(name, ref);
      const childTarget = mount ? undefined : target === name ? provider.defaultAction : target?.slice(name.length + 1);
      if (!mount && target === name && !childTarget) return;
      const fragments = new Map<string, Json>();
      if (mount && source.doc) {
        for (const pointer of mount.pointers) fragments.set(pointer, commandFragment(source.doc, pointer, source.file));
      }
      // 未写 exports 的中间项目按前缀转导。一次挂载的多个目标可落在不同依赖上。
      const forwarded = !mount && options.commandNames
        ? new Set([...options.commandNames].filter(key => key.startsWith(name + ".")).map(key => key.slice(name.length + 1)))
        : undefined;
      const child = await project(provider, mode, chain, {
        target: childTarget, kind: mount ? "cli" : target === name ? "action" : options.kind,
        publicOnly: true, scope: environment, requests: options.requests,
        commandNames: mount ? mount.names : forwarded, fragments,
      });
      if (child.selected) selected = child.selected;
      if (mode === "list" && group === "plugins") imports.set(name, commandImport(source, child, at, fragments));
      if (mount) return;
      for (const item of child.entries) {
        const binding = item.kind === "action" ? child.registry.get(item.name) : undefined;
        const qualified = name + "." + item.name;
        if (target === undefined || target === qualified) register({ ...item, name: qualified }, scope, binding);
        if (item.kind === "action" && item.name === provider.defaultAction && (target === undefined || target === name)) {
          register({ ...item, name }, scope, binding?.asDefault?.(item.name) ?? binding);
        }
      }
      return;
    }

    const info = { name, declaredName: name, ...origin, ...entryInfo(spec, doc, at) };
    if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
    const module = "native" in spec ? undefined : text(spec.module, at + ".module");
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
        const plan = target === undefined ? undefined
          : await composition(request, definition, options.version, environment, parents, options.requests);
        // 多层默认导出可能将 left.lib.route 缩写为 left。补齐省略的部分，
        // 确保组合内部仍以 left.lib. 查重，与具名调用一致、与其他别名隔离。
        const bind = (suffix: string): ProjectBinding => ({
          ...local,
          asDefault: key => bind("." + key + suffix),
          plugin: { default: (input, ctx) => runComposition(plan?.source ?? request, input, plan?.registry ?? registry, ctx,
            ctx && (ctx.action + suffix).slice(0, -name.length)) },
        });
        binding = bind("");
      } else {
        // Node 会缓存求值失败的 ESM。仅失败过的入口重试时使用新 URL，成功路径沿用原模块身份。
        const load = async (retry?: string): Promise<Binding> => {
          try {
            return await loadModule(module, base, at, local, undefined, name, retry);
          } catch (error) {
            if (!environment) throw error;
            const next = randomUUID();
            environment.retries.set(at, next);
            if (!retry && error instanceof Error && error.cause instanceof Error) {
              if (seenFailures.has(error.cause)) return load(next);
              seenFailures.add(error.cause);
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
    if (group === "plugins" && targetedExports) {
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
    && !entries.some(item => item.kind === "action" && item.name === defaultAction)) {
    throw new Error(file + " defaultAction：" + defaultAction + " 不是公开动作");
  }
  if (mode === "list" && options.kind !== "action") {
    for (const { name, spec, targets } of commands.declarations()) {
      if (target !== undefined && name !== target) continue;
      const at = file + " exports.cli." + name;
      checkName(name, at);
      if (targetedExports) await checkPrivate(name, "cli");
      const info = { name, declaredName: name, ...origin, kind: "cli" as const, manifest: file, ...entryInfo(spec, doc, at) };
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
