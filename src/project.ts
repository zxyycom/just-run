import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { readCommandInput } from "../plugins/cli/file-input.ts";
import { projectCommands, type CommandImports, type CommandTree } from "../plugins/cli/mounts.ts";
import { runCommand } from "../plugins/cli/tree.ts";
import { commandFragment } from "../plugins/dsl/index.ts";
import { nested } from "./bindings.ts";
import { bindingOptions, checkName, entryInfo, loadModule, readDocument, text, type EntryExample } from "./config.ts";
import { selectProject } from "./install.ts";
import { checkRuntime, projectRef, sameLocation, type Pins } from "./install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { compose, object, type Binding, type Context, type Json, type Quotas } from "./model.ts";
import { expandRequest } from "./request.ts";
import { createRuntime } from "./runtime.ts";
import { commandTarget, runAction } from "./structured.ts";
import { terminalMode } from "./terminal.ts";

// 输入是一个局部只读动作。槽位由运行时按需取值，不在请求文本中替换数据。
export async function runComposition(
  source: string | { file: string; request: ReturnType<typeof expandRequest> },
  input: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "",
): Promise<Json> {
  const local = new Map(registry);
  const snapshot = structuredClone(input);
  local.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  const file = typeof source === "string" ? source : source.file;
  const { kind, tasks, schedule } = typeof source === "string" ? expandRequest(await readDocument(file), local) : source.request;
  const run = ctx?.[compose];
  if (ctx && !run) throw new Error(file + "：当前运行时不支持嵌套组合");
  const rows = run ? await run(tasks, local, schedule, prefix)
    : await createRuntime(local).run(tasks, file, undefined, schedule);
  return kind === "run" ? rows[0].result : rows;
}

export type Entry = {
  name: string;
  version: string;
  project: string;
  description: string;
  example?: EntryExample;
  help?: string;
} & (
  | { kind: "cli"; entry: string; manifest: string; exportName?: string; terminal?: boolean } & (CommandTree | { tree?: never; targets?: never })
  | { kind: "action"; entry?: never; manifest?: never } & Omit<Binding, "plugin">
);

type Options = { dev?: boolean; version?: string; target?: string };
type ProjectSource = string | ProjectDefinition;
type ProjectBinding = Binding & { asDefault?: (name: string) => ProjectBinding };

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
    if (ref.kind === "request") {
      const { registry } = await loadProject(manifest, { version: selected });
      return runComposition(resolve(base, ref.path), input, registry);
    }
    // 文件可以给动作传入回调或嵌套槽位。沿实际输入补齐绑定，避免加载无关模块。
    const definition = await readProjectDefinition(manifest);
    const registry = new Map<string, Binding>();
    async function bind(action: string, value: Json) {
      let binding = registry.get(action);
      if (!binding) {
        const loaded = await loadProject(definition, { version: selected, target: action });
        binding = loaded.registry.get(action);
        if (!binding) return; // 由统一预检报告未绑定的位置。
        registry.set(action, binding);
      }
      for (const call of nested(binding, value).values()) {
        await bind(call.action, call.input);
      }
    }
    await bind(ref.action, input);
    return runAction(ref.action, input, registry);
  }, invocation, readCommandInput);
}

export async function loadProject(source: ProjectSource, options: Options = {}): Promise<{
  registry: Map<string, Binding>; limits?: Quotas;
}> {
  const { registry, limits } = await project(source, "load", [], options);
  return { registry, limits };
}

export async function listProject(file: ProjectSource, version?: string): Promise<Entry[]> {
  const { entries } = await project(file, "list", [], { version });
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
) {
  return {
    entries: child.entries.filter(item => item.kind === "cli"),
    internal(pointer: string) {
      if (!source.doc) throw new Error(at + "：没有可供引用的源码声明 " + pointer);
      const { spec, targets } = child.expand(pointer, commandFragment(source.doc, pointer, source.file));
      return { name: pointer, tree: spec, targets };
    },
  };
}

export async function commandTree(project: ProjectDefinition, name: string) {
  const entries = await listProject(project);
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

function isComposition(action: unknown) {
  const module = object(action) ? action.module : action;
  return typeof module === "string" && /\.ya?ml$/i.test(module);
}

// 和本地命令共用逐层选源、默认动作与可见性。托管要先查到声明及签名，
// 待整个组合的来源和依赖核对完毕后才允许 import。
type Selected = {
  owner: ProjectDefinition; name: string; at: string; module?: string;
  settings: Omit<Binding, "plugin">;
};

export async function selectAction(owner: ProjectDefinition, target: string, consumer?: string) {
  const { selected } = await project(owner, "select", consumer ? [await realpath(consumer)] : [], { target });
  if (!selected) throw new Error(owner.file + "：未找到" + (consumer ? "公开" : "") + "动作 " + target);
  return selected;
}

// 每个声明文件有自己的运行表。向上层只传公开条目，组合闭包仍使用声明处的表。
async function project(source: ProjectSource, mode: "load" | "list" | "select", parents: string[], options: Options): Promise<{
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
  // 仅直接命令按动作名裁剪。选中 YAML 动作后，其内部请求仍可使用声明处的完整运行表。
  let { target } = options;
  if (mode !== "select" && target !== undefined && isComposition(definition.actions[target])) target = undefined;
  let selected: Selected | undefined;
  const registry = new Map<string, ProjectBinding>();
  const dev = new Map<string, ProjectBinding>();
  const entries: Entry[] = [];
  const names = new Set<string>();
  const imports: CommandImports = new Map();
  const commands = projectCommands(definition, imports);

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
    if (target !== undefined) {
      // 命令可用本项目私有动作；跨项目只能沿公开别名逐层匹配。
      if (parents.length && scope !== "export") return;
      if (target !== name && !(ref && target.startsWith(name + "."))) return;
    }
    if (ref) {
      // 显式选版只作用于本层；子项目自己的依赖遵循它的锁。
      const requested = group === "plugins" && selection?.alias === name ? selection.version : undefined;
      const source = await selectProject(file, name, ref, requested);
      const dependency = await readProjectDefinition(source.file, source.doc);
      const childTarget = target === name ? dependency.defaultAction : target?.slice(name.length + 1);
      if (target === name && !childTarget) return;
      const child = await project(dependency, mode, chain, { target: childTarget });
      if (child.selected) selected = child.selected;
      if (mode === "list" && group === "plugins") imports.set(name, commandImport(source, child, at));
      for (const item of child.entries) {
        const binding = item.kind === "action" ? child.registry.get(item.name) : undefined;
        const qualified = name + "." + item.name;
        if (target === undefined || target === qualified) register({ ...item, name: qualified }, scope, binding);
        if (item.kind === "action" && item.name === dependency.defaultAction && (target === undefined || target === name)) {
          register({ ...item, name }, scope, binding?.asDefault?.(item.name) ?? binding);
        }
      }
      return;
    }

    const info = { name, project: projectName, version, ...entryInfo(spec, doc, at) };
    if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
    const module = "native" in spec ? undefined : text(spec.module, at + ".module");
    const settings = await bindingOptions(spec, base, at, limits, version);
    let binding: Binding | undefined;
    if (mode === "select") {
      selected = { owner: definition, name, at, module, settings };
    } else if (mode === "load") {
      if (!module) {
        const { nativePlugin } = await import("./native.ts");
        binding = { ...settings, plugin: nativePlugin(file, spec) };
      } else if (isComposition(module)) {
        const request = resolve(base, module);
        // 多层默认导出可能将 left.lib.route 缩写为 left。补齐省略的部分，
        // 确保组合内部仍以 left.lib. 查重，与具名调用一致、与其他别名隔离。
        const bind = (suffix: string): ProjectBinding => ({
          ...settings,
          asDefault: key => bind("." + key + suffix),
          plugin: { default: (input, ctx) => runComposition(request, input, registry, ctx,
            ctx && (ctx.action + suffix).slice(0, -name.length)) },
        });
        binding = bind("");
      } else {
        binding = await loadModule(module, base, at, settings);
      }
    }
    register({ ...info, ...settings, kind: "action" }, scope, binding);
  }

  for (const group of ["plugins", "devPlugins"] as const) {
    if (group === "devPlugins" && !options.dev) continue;
    for (const [name, spec] of Object.entries(definition[group])) await declare(name, spec, group);
  }
  for (const [name, spec] of Object.entries(definition.actions)) await declare(name, spec, "exports.actions");
  const { defaultAction } = definition;
  if (defaultAction && doc.exports === undefined && (target === undefined || target === defaultAction)
    && !entries.some(item => item.kind === "action" && item.name === defaultAction)) {
    throw new Error(file + " defaultAction：" + defaultAction + " 不是公开动作");
  }
  if (mode === "list") {
    for (const { name, spec, targets } of commands.declarations()) {
      const at = file + " exports.cli." + name;
      checkName(name, at);
      const info = { name, project: projectName, version, kind: "cli" as const, manifest: file, ...entryInfo(spec, doc, at) };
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
