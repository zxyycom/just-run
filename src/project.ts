import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { projectCommands, type CommandImports, type CommandTree } from "../plugins/cli/mounts.ts";
import { runCommand } from "../plugins/cli/tree.ts";
import { commandFragment } from "../plugins/dsl/index.ts";
import { bindingOptions, checkName, entryInfo, loadModule, readDocument, text, type EntryExample } from "./config.ts";
import { selectProject } from "./install.ts";
import { checkRuntime, projectRef } from "./install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { compose, object, type Binding, type Context, type Json, type Quotas } from "./model.ts";
import { expandRequest } from "./request.ts";
import { createRuntime } from "./runtime.ts";
import { commandTarget, runAction } from "./structured.ts";
import { terminalMode } from "./terminal.ts";

// 输入是一个局部只读动作。槽位由运行时按需取值，不在请求文本中替换数据。
export async function runComposition(
  file: string, input: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "",
): Promise<Json> {
  const local = new Map(registry);
  const snapshot = structuredClone(input);
  local.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  const { kind, tasks, schedule } = expandRequest(await readDocument(file), local);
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
    const { registry } = await loadProject(manifest, {
      version: manifest === cli.manifest ? selection : undefined, target: ref.kind === "action" ? ref.action : undefined,
    });
    if (ref.kind === "request") return runComposition(resolve(base, ref.path), input, registry);
    return runAction(ref.action, input, registry);
  }, invocation);
}

export async function loadProject(source: ProjectSource, options: Options = {}): Promise<{
  registry: Map<string, Binding>; limits?: Quotas;
}> {
  const { registry, limits } = await project(source, true, [], options);
  return { registry, limits };
}

export async function listProject(file: ProjectSource, version?: string): Promise<Entry[]> {
  const { entries } = await project(file, false, [], { version });
  // 构建和转导都保留原模板，只有展示时才知道调用方的入口。
  return entries;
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

// 每个声明文件有自己的运行表。向上层只传公开条目，组合闭包仍使用声明处的表。
async function project(source: ProjectSource, load: boolean, parents: string[], options: Options): Promise<{
  registry: Map<string, Binding>; limits?: Quotas; entries: Entry[];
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
  if (target !== undefined && isComposition(definition.actions[target])) target = undefined;
  const registry = new Map<string, Binding>();
  const dev = new Map<string, Binding>();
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
    const ref = group === "plugins" ? refs[name] : group === "devPlugins" ? projectRef(spec, at, false) : undefined;
    if (target !== undefined) {
      // 命令可用本项目私有动作；跨项目只能沿公开别名逐层匹配。
      if (parents.length && scope !== "export") return;
      if (ref ? !target.startsWith(name + ".") : target !== name) return;
    }
    if (ref) {
      // 显式选版只作用于本层；子项目自己的依赖遵循它的锁。
      const selected = group === "plugins" && selection?.alias === name ? selection.version : undefined;
      const source = await selectProject(file, name, ref, selected);
      const dependency = await readProjectDefinition(source.file, source.doc);
      const child = await project(dependency, load, chain, { target: target?.slice(name.length + 1) });
      if (!load && group === "plugins") {
        imports.set(name, {
          entries: child.entries.filter(item => item.kind === "cli"),
          internal(pointer) {
            if (!source.doc) throw new Error(at + "：没有可供引用的源码声明 " + pointer);
            const { spec, targets } = child.expand(pointer, commandFragment(source.doc, pointer));
            return { name: pointer, tree: spec, targets };
          },
        });
      }
      for (const item of child.entries) {
        const binding = item.kind === "action" ? child.registry.get(item.name) : undefined;
        register({ ...item, name: name + "." + item.name }, scope, binding);
      }
      return;
    }

    const info = { name, project: projectName, version, ...entryInfo(spec, doc, at) };
    if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
    const module = "native" in spec ? undefined : text(spec.module, at + ".module");
    const settings = await bindingOptions(spec, base, at, limits, version);
    let binding: Binding | undefined;
    if (load) {
      if (!module) {
        const { nativePlugin } = await import("./native.ts");
        binding = { ...settings, plugin: nativePlugin(file, spec) };
      } else if (isComposition(module)) {
        const request = resolve(base, module);
        binding = { ...settings, plugin: {
          // 内部按声明处的短名查找，运行时按调用方看到的完整实例名查重。
          default: (input, ctx) => runComposition(request, input, registry, ctx, ctx?.action.slice(0, -name.length)),
        } };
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
  if (!load) {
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
  return { registry: dev.size ? new Map([...registry, ...dev]) : registry, limits, entries, expand: commands.expand };
}
