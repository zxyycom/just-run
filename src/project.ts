import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { bindingOptions, checkName, entryInfo, loadModule, readDocument, text } from "./config.ts";
import { selectProject } from "./install.ts";
import { checkRuntime, dependencies, projectRef } from "./install-release.ts";
import { compose, object, type Binding, type Context, type Json, type Quotas } from "./model.ts";
import { expandRequest, readQuotas } from "./request.ts";
import { createRuntime } from "./runtime.ts";
import { terminalMode } from "./terminal.ts";

export async function findProject(start = process.cwd()): Promise<string | undefined> {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const file = join(dir, "jr.yaml");
    const info = await stat(file).catch((error: unknown) => {
      if (!object(error) || error.code !== "ENOENT") throw error;
    });
    if (info?.isFile()) return file;
    if (dirname(dir) === dir) return;
  }
}

// 输入是一个局部只读动作。槽位由运行时按需取值，不在请求文本中替换数据。
export async function runComposition(
  file: string, input: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "",
): Promise<Json> {
  const local = new Map(registry);
  const snapshot = structuredClone(input);
  local.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  const request = await readDocument(file);
  const { tasks, schedule } = expandRequest(request, local);
  const run = ctx?.[compose];
  if (ctx && !run) throw new Error(file + "：当前运行时不支持嵌套组合");
  const rows = run ? await run(tasks, local, schedule, prefix)
    : await createRuntime(local).run(tasks, file, undefined, schedule);
  return object(request) && ("tasks" in request || "variants" in request) ? rows : rows[0].result;
}

type Entry = {
  name: string;
  version: string;
  project: string;
  description: string;
  example?: string;
  help?: string;
} & (
  | { kind: "cli"; entry: string; manifest: string; terminal?: boolean }
  | { kind: "action"; entry?: never; manifest?: never } & Omit<Binding, "plugin">
);

type Options = { dev?: boolean; version?: string };
type ProjectSource = string | { file: string; doc: Record<string, unknown> };

export async function loadProject(source: ProjectSource, options: Options = {}): Promise<{
  registry: Map<string, Binding>; limits?: Quotas;
}> {
  const { registry, limits } = await project(source, true, [], options);
  return { registry, limits };
}

export async function listProject(file: string, version?: string): Promise<Entry[]> {
  const { entries } = await project(file, false, [], { version });
  // 依赖可能被多层转导，等所有别名拼齐后再展开示例。
  return entries.map(entry => ({
    ...entry,
    example: entry.example?.replaceAll("{name}", () => entry.name),
  }));
}

function table(value: unknown, at: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!object(value)) throw new Error(at + "：需要具名对象");
  return value;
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

// 每个声明文件有自己的运行表。向上层只传公开条目，组合闭包仍使用声明处的表。
async function project(source: ProjectSource, load: boolean, parents: string[], options: Options): Promise<{
  registry: Map<string, Binding>; limits?: Quotas; entries: Entry[];
}> {
  const file = typeof source === "string" ? resolve(source) : source.file;
  const identity = await realpath(file);
  const chain = [...parents, identity];
  if (parents.includes(identity)) throw new Error("项目循环依赖：" + chain.join(" -> "));
  const doc = typeof source === "string" ? table(await readDocument(file), file) : source.doc;
  checkRuntime(doc.runtime, file);
  const base = dirname(file);
  const projectName = doc.name === undefined ? basename(base) : text(doc.name, file + " name");
  const version = doc.version === undefined ? "local" : text(doc.version, file + " version");
  const limits = "limits" in doc ? readQuotas(doc.limits, file + " limits", "limits") : undefined;
  const refs = dependencies(doc, file, true);
  const selection = options.version === undefined ? undefined : selectVersion(Object.keys(refs), file, options.version);
  const exported = table(doc.exports, file + " exports");
  const registry = new Map<string, Binding>();
  const dev = new Map<string, Binding>();
  const entries: Entry[] = [];
  const names = new Set<string>();

  function register(item: Entry, scope: "export" | "private" | "dev", binding?: Binding) {
    const key = item.kind + ":" + item.name;
    if (names.has(key)) throw new Error(file + "：最终名称冲突 " + item.name);
    names.add(key);
    if (scope === "export") entries.push(item);
    if (binding) (scope === "dev" ? dev : registry).set(item.name, binding);
  }

  async function declare(name: string, value: unknown, group: "plugins" | "devPlugins" | "exports.actions" | "exports.cli") {
    const at = file + " " + group + "." + name;
    if (group !== "plugins") checkName(name, at);
    const spec = typeof value === "string" ? { module: value } : table(value, at);
    const scope = group === "devPlugins" ? "dev" : group === "plugins" && doc.exports !== undefined ? "private" : "export";
    const ref = group === "plugins" ? refs[name] : group === "devPlugins" ? projectRef(spec, at, false) : undefined;
    if (ref) {
      // 显式选版只作用于本层；子项目自己的依赖遵循它的锁。
      const selected = group === "plugins" && selection?.alias === name ? selection.version : undefined;
      const source = await selectProject(file, name, ref, selected);
      const child = await project(source.doc ? source : source.file, load, chain, {});
      for (const item of child.entries) {
        const binding = item.kind === "action" ? child.registry.get(item.name) : undefined;
        register({ ...item, name: name + "." + item.name }, scope, binding);
      }
      return;
    }

    if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
    const module = "native" in spec ? undefined : text(spec.module, at + ".module");
    const info = { name, project: projectName, version, ...entryInfo(spec, doc, at) };
    if (group === "exports.cli") {
      if (!module) throw new Error(at + "：需要命令入口");
      const terminal = terminalMode(spec.output, module, at);
      register({ ...info, kind: "cli", entry: resolve(base, module), manifest: file, terminal: terminal || undefined }, scope);
      return;
    }
    const settings = await bindingOptions(spec, base, at, limits, version);
    let binding: Binding | undefined;
    if (load) {
      if (!module) {
        const { nativePlugin } = await import("./native.ts");
        binding = { ...settings, plugin: nativePlugin(file, spec) };
      } else if (/\.ya?ml$/i.test(module)) {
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
    for (const [name, spec] of Object.entries(table(doc[group], file + " " + group))) await declare(name, spec, group);
  }
  for (const kind of ["actions", "cli"] as const) {
    const group = `exports.${kind}` as const;
    for (const [name, spec] of Object.entries(table(exported[kind], file + " " + group))) await declare(name, spec, group);
  }
  // 作者命令另取扩展表；已导出的组合不能借作者命令访问开发依赖。
  return { registry: dev.size ? new Map([...registry, ...dev]) : registry, limits, entries };
}
