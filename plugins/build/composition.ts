import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { checkSchemas, nested } from "../../src/bindings.ts";
import { bindingOptions, checkName, moduleParts, readDocument } from "../../src/config.ts";
import { checkRuntime } from "../../src/install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "../../src/manifest.ts";
import { object, type Binding, type Json } from "../../src/model.ts";
import { expand } from "../../src/request.ts";
import { commandTarget } from "../../src/structured.ts";
import type { CommandTree } from "../cli/mounts.ts";

export type EntryKind = "cli" | "actions";
type Local = Pick<Binding, "slots" | "readOnly"> & {
  spec: Record<string, unknown>; at: string; base: string; version: string; alias?: string; prefix: string;
  scope?: () => Promise<Map<string, Local>>;
};

// 构建时只读声明，不加载作者代码，也不把开发依赖带进公开组合。
export async function compositionBindings(project: ProjectDefinition, root = true) {
  const locals = new Map<string, Local>();
  async function collect(owner: ProjectDefinition, prefix: string, parents: string[], alias?: string) {
    const { file, doc, plugins, actions, refs, version } = owner;
    const identity = await realpath(file);
    if (parents.includes(identity)) throw new Error("项目循环依赖：" + [...parents, identity].join(" -> "));
    checkRuntime(doc.runtime, file);
    const base = dirname(file);
    // 与项目装配一致：声明 exports 后，外层只能看到显式导出的动作。
    const scope = prefix ? () => compositionBindings(owner, false) : undefined;
    for (const [group, entries] of [["plugins", plugins], ["exports.actions", actions]] as const) {
      if (prefix && group === "plugins" && doc.exports !== undefined) continue;
      for (const [key, value] of Object.entries(entries)) {
        const at = file + " " + group + "." + key;
        checkName(key, at);
        const name = prefix + key;
        const ref = group === "plugins" && refs[key];
        if (ref) {
          const { selectProject } = await import("../../src/install.ts");
          const source = await selectProject(file, key, ref);
          const child = await readProjectDefinition(source.file, source.doc);
          await collect(child, name + ".", [...parents, identity], root ? alias ?? key : undefined);
          continue;
        }
        if (locals.has(name)) throw new Error(at + "：最终名称冲突 " + name);
        const spec = typeof value === "string" ? { module: value } : value;
        if (!object(spec)) throw new Error(at + "：需要模块声明");
        const { slots, readOnly } = await bindingOptions({ slots: spec.slots, readOnly: spec.readOnly }, base, at);
        locals.set(name, { at, spec, slots, readOnly, base, version, alias, scope, prefix });
      }
    }
  }
  await collect(project, "", []);
  return locals;
}

type Locals = ReadonlyMap<string, Local>;
export type TreeEntry = CommandTree & { name: string };

const quote = JSON.stringify;
const literal = (value: unknown) => `JSON.parse(${quote(quote(value))})`;

// 只收集实际挂载目标所属项目的进程入口，与公开命令名无关。
function collectWorkers(owner: ProjectDefinition, workers: Map<string, string>) {
  const { file: manifest, doc } = owner;
  const entries = doc.buildWorkers;
  if (entries === undefined) return;
  if (!object(entries)) throw new Error(manifest + " buildWorkers：需要具名对象");
  for (const [id, path] of Object.entries(entries)) {
    checkName(id, manifest + " buildWorkers");
    if (typeof path !== "string" || !/\.[cm]?[jt]s$/.test(path)) {
      throw new Error(manifest + " buildWorkers." + id + "：需要本地 JS/TS 入口");
    }
    const file = resolve(dirname(manifest), path);
    if (workers.has(id) && workers.get(id) !== file) throw new Error(manifest + "：子进程入口冲突 " + id);
    workers.set(id, file);
  }
}

// 固定请求只在构建时展开并裁剪绑定，预检、槽位、实参和结果交给原运行时。
export function compositionBuilder(embedded: Set<string>, runtime = "./runtime.js") {
  const imports: string[] = [];
  const requests = new Set<string>();

  function modulePlugin(path: string, member: string) {
    const fn = "fn" + imports.length;
    // 与 loadModule 一致：默认绑定使用整个模块（含 key/resume/cancel），具名绑定只取该函数。
    if (member === "default") {
      imports.push(`import ${fn}, * as ${fn}Module from ${quote(path)};`);
      return `{...${fn}Module, default:${fn}}`;
    }
    imports.push(`import { ${quote(member)} as ${fn} } from ${quote(path)};`);
    return `{default:${fn}}`;
  }

  async function plugin(local: Local, locals: Locals, name: string, parents: string[]) {
    const { spec, at, base, alias } = local;
    if (alias) embedded.add(alias);
    const unsupported = ["callbacks", "uses", "declaration", "native"].find(k => k in spec);
    if (unsupported) throw new Error(at + "：固定组合不支持 " + unsupported);
    const options = await bindingOptions(spec, base, at, undefined, local.version);
    checkSchemas(options, at);
    const { path, member } = moduleParts(typeof spec.module === "string" ? spec.module : "", at);
    const file = resolve(base, path);
    let handler: string;
    if (/\.ya?ml$/i.test(path) && !member) {
      const scope = local.scope ? await local.scope() : locals;
      const run = await fixed(scope, file, !!local.readOnly, parents, local.prefix);
      handler = `{default:${run}}`;
    } else {
      if (!/\.[cm]?[jt]s$/i.test(path) || /^https?:/i.test(path)) {
        throw new Error(at + "：固定组合需要本地 JS/TS 函数，可用 # 指定导出");
      }
      handler = modulePlugin(file, member ?? "default");
    }
    return `[${quote(name)}, {...${literal(options)}, plugin:${handler}}]`;
  }

  async function fixed(locals: Locals, source: string, readOnly: boolean, parents: string[] = [], prefix = ""): Promise<string> {
    if (parents.includes(source)) throw new Error(source + "：固定组合循环引用");
    requests.add(source);
    const request = await readDocument(source);
    if (!object(request) || "tasks" in request || "variants" in request || "schedule" in request) {
      throw new Error(source + "：固定组合仅支持不带调度的单根 run 请求");
    }
    const [task] = expand(request, locals);
    if (readOnly && task.action !== "input" && !locals.get(task.action)?.readOnly) {
      throw new Error(source + "：只读组合只能调用只读动作 $" + task.action);
    }
    const used = new Map<string, Local>();
    function visit(name: string, input: Json) {
      if (name === "input") return;
      const local = locals.get(name);
      if (!local) throw new Error(source + "：固定组合需要本地绑定 $" + name);
      used.set(name, local);
      for (const call of nested(local, input).values()) visit(call.action, call.input);
    }
    visit(task.action, task.input);
    const entries = [];
    for (const [name, local] of used) entries.push(await plugin(local, locals, name, [...parents, source]));
    return `(value, ctx) => runFixed(${literal(task)}, value, new Map([${entries.join(",")}]), ctx, ${quote(prefix)})`;
  }

  const use = `import {runAction, runFixed, runCommand, writeTerminal} from ${quote(runtime)};`;

  async function command(root: Locals, main: string, source: string, { name, targets }: TreeEntry) {
    const handlers: string[] = [];
    const workers = new Map<string, string>();
    const scopes = new Map<string, Locals>();
    for (const [key, { target, manifest, version, alias }] of targets) {
      if (alias) embedded.add(alias);
      requests.add(manifest);
      const ref = commandTarget(target, manifest + " exports.cli." + name);
      let locals = scopes.get(manifest);
      if (!locals) {
        const owner = await readProjectDefinition(manifest);
        collectWorkers(owner, workers);
        locals = manifest === source ? root : await compositionBindings(owner, false);
        scopes.set(manifest, locals);
      }
      let run: string;
      if (ref.kind === "request") {
        run = await fixed(locals, resolve(dirname(manifest), ref.path), false);
      } else {
        let binding: string;
        let action = name;
        if (ref.kind === "module") {
          const handler = modulePlugin(resolve(dirname(manifest), ref.path), ref.member);
          binding = `[${quote(name)}, {version:${quote(version)}, plugin:${handler}}]`;
        } else {
          action = ref.action;
          const local = locals.get(action);
          if (!local) throw new Error(manifest + "：命令需要本地绑定 " + target);
          binding = await plugin(local, locals, action, []);
        }
        run = `input => runAction(${quote(action)}, input, new Map([${binding}]))`;
      }
      // 每个目标保留自己的静态导入，Bun 能校验导出，执行时只初始化选中分支。
      const branch = main + "." + handlers.length + ".js";
      await writeFile(branch, [use, ...imports.splice(0), "export default " + run + ";"].join("\n"));
      handlers.push(`[${quote(key)}, () => import(${quote("./" + basename(branch))})]`);
    }
    return { handlers, workers };
  }

  async function writeEntry(locals: Locals, main: string, entry: {
    source: string; composition?: EntryKind; tree?: TreeEntry; readOnly: boolean; terminal?: boolean; buildRuntime?: string;
  }) {
    if (entry.tree) {
      const { handlers, workers } = await command(locals, main, entry.source, entry.tree);
      const { name, tree: spec } = entry.tree;
      const invoke = `args => runCommand(process.env.JR_INVOKED_AS || ${quote(name)}, ${literal(spec)}, args, invoke)`;
      const launch = entry.buildRuntime && name === "jr"
        ? `const { start } = await import(${quote(resolve(dirname(entry.buildRuntime), "start.ts"))});\nawait start(${invoke});`
        : `writeTerminal(await (${invoke})(process.argv.slice(2)));`;
      const branches = [...workers].map(([id, file]) => `[${quote(id)}, () => import(${quote(file)})]`);
      const dispatch = workers.size ? `if (process.send && process.argv[2] === "--jr-worker") {
  const worker = new Map([${branches.join(",")}]).get(process.argv[3]);
  if (!worker) throw new Error("未知子进程入口");
  await worker();
} else { ${launch} }` : launch;
      await writeFile(main, `${use}
const handlers = new Map([${handlers.join(",")}]);
async function invoke(target, input) {
  const { default: run } = await handlers.get(target)();
  return run(input);
}
${dispatch}`);
      return;
    }
    const run = await fixed(locals, entry.source, entry.readOnly);
    const print = entry.terminal ? "writeTerminal(result)" : "console.log(JSON.stringify(result))";
    const end = entry.composition === "cli" ? "const result = await run(process.argv.slice(2)); " + print : "export default run;";
    await writeFile(main, [use, ...imports, "const run = " + run + ";", end].join("\n"));
  }

  return { requests, writeEntry };
}
