import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { asJson, checkSchemas, nested, slotsOf } from "../../src/bindings.ts";
import { bindingOptions, checkName, moduleParts, readDocument } from "../../src/config.ts";
import { publicAction, type BindingSource } from "../../src/descriptions.ts";
import { checkRuntime } from "../../src/install-release.ts";
import { readProjectDefinition, type ProjectDefinition } from "../../src/manifest.ts";
import { object, type Binding, type Json, type Task } from "../../src/model.ts";
import { expand } from "../../src/request.ts";
import { commandTarget } from "../../src/structured.ts";
import type { CommandTree } from "../cli/mounts.ts";

export type EntryKind = "cli" | "actions";
type Local = Pick<Binding, "slots" | "callbacks" | "opaque" | "readOnly"> & {
  spec: Record<string, unknown>; at: string; owner: ProjectDefinition; alias?: string; prefix: string; name: string;
  environment: ProjectDefinition;
};

// 构建时只读声明，不加载作者代码，也不把开发依赖带进公开组合。
export async function compositionBindings(project: ProjectDefinition, root = true) {
  const locals = new Map<string, Local>();
  const empty = new Map<string, { doc: Json; files: Set<string> }>();
  async function collect(owner: ProjectDefinition, prefix: string, parents: string[], alias?: string) {
    const { file, doc, plugins, actions, refs } = owner;
    const identity = await realpath(file);
    const chain = [...parents, identity];
    if (parents.includes(identity)) throw new Error("项目循环依赖：" + chain.join(" -> "));
    checkRuntime(doc.runtime, file);
    const files = new Set([identity]);
    const base = dirname(file);
    // 与项目装配一致：声明 exports 后，外层只能看到显式导出的动作。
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
          // 逐别名选源并展开当前声明。只有同一修订的空子图与挂载前缀无关。
          const child = await readProjectDefinition(source.file, source.doc);
          const known = empty.get(child.file);
          let nested = known && isDeepStrictEqual(known.doc, child.doc) && !chain.some(parent => known.files.has(parent))
            ? known.files : undefined;
          if (!nested) {
            const before = locals.size;
            // 带点的兄弟别名可能已经占用这个全名，不能借它补齐子项目的默认动作。
            const member = child.defaultAction && name + "." + child.defaultAction;
            const occupied = member && locals.has(member);
            nested = await collect(child, name + ".", chain, root ? alias ?? key : undefined);
            if (member) {
              const target = !occupied && locals.get(member);
              if (!target) throw new Error(at + "：缺少默认动作 " + child.defaultAction);
              if (locals.has(name)) throw new Error(at + "：最终名称冲突 " + name);
              locals.set(name, target);
            }
            if (locals.size !== before) continue;
            empty.set(child.file, { doc: child.doc, files: nested });
          }
          for (const path of nested) files.add(path);
          continue;
        }
        if (locals.has(name)) throw new Error(at + "：最终名称冲突 " + name);
        const spec = typeof value === "string" ? { module: value } : value;
        if (!object(spec)) throw new Error(at + "：需要模块声明");
        // 展开和裁剪只需知道回调位置；选中动作后再读取它的外置 Schema。
        const paths = object(spec.callbacks)
          ? Object.fromEntries(Object.keys(spec.callbacks).map(path => [path, {}]))
          : spec.callbacks;
        const { slots, callbacks, opaque, readOnly } = await bindingOptions({
          slots: spec.slots, callbacks: paths, opaque: spec.opaque, readOnly: spec.readOnly,
        }, base, at);
        locals.set(name, { at, spec, slots, callbacks, opaque, readOnly, owner, alias, prefix, name: key, environment: project });
      }
    }
    return files;
  }
  await collect(project, "", []);
  return locals;
}

type Locals = ReadonlyMap<string, Local>;

// 只检查实际内联的动作。依赖可在调用环境按别名部署，也可能在声明处已要求托管。
function requireLocal({ spec, at, environment, owner, name }: Local, target: string) {
  function check(project: ProjectDefinition, action: string) {
    const table = project.doc.deployment;
    if (table === undefined) return;
    const location = project.file + " deployment";
    if (!object(table)) throw new Error(location + "：需要按动作名绑定的对象，请改用 openProject()");
    if (Object.hasOwn(table, action)) {
      throw new Error(location + "." + action + "：固定组合不能内联托管动作，请改用 openProject()");
    }
  }
  check(environment, target);
  if (owner !== environment) check(owner, name);
  if (spec.hosted !== undefined && typeof spec.hosted !== "boolean") throw new Error(at + ".hosted：需要布尔值");
  if (spec.hosted) throw new Error(at + ".hosted：固定组合不能内联托管动作，请改用 openProject()");
}

// 只沿已声明的槽位和回调查找依赖，普通数据里的 $ 键不参与绑定。
export function requestBindings(locals: Locals, task: Task, source: string) {
  const used = new Map<string, Local>();
  function visit(name: string, input?: Json) {
    if (name === "input") return;
    const local = locals.get(name);
    if (!local) throw new Error(source + "：固定组合需要本地绑定 $" + name);
    used.set(name, local);
    // 回调只绑定目标，{} 不是可以继续展开的实参。
    if (input === undefined) return;
    for (const call of nested(local, input).values()) visit(call.action, call.callback ? undefined : call.input);
  }
  visit(task.action, task.input);
  return used;
}

type CommandRuntime = { module: string; file?: string; start?: string; options?: Record<string, unknown> };
export type TreeEntry = CommandTree & {
  name: string; runtime?: CommandRuntime;
  launches?: Map<string, Record<string, unknown> | undefined>; defaultCli?: string;
};
export type CompositionEntry = {
  source: string; composition?: EntryKind; tree?: TreeEntry; readOnly: boolean; terminal?: boolean;
};

const quote = JSON.stringify;
const literal = (value: unknown) => `JSON.parse(${quote(quote(value))})`;

function localModule(manifest: string, path: unknown, at: string) {
  if (typeof path !== "string" || !/\.[cm]?[jt]s$/i.test(path) || /^https?:/i.test(path)) {
    throw new Error(manifest + " " + at + "：需要本地 JS/TS 入口");
  }
  return resolve(dirname(manifest), path);
}

// 命令树直接使用该运行时，并随制品携带一份供下一轮构建。只有显式声明 start 才接管启动。
export function commandRuntime(manifest: string, key: string, value: unknown): CommandRuntime {
  const at = "buildRuntime." + key;
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec) || Object.keys(spec).some(field => !["module", "start", "options", "file"].includes(field))) {
    throw new Error(manifest + " " + at + "：需要运行时路径或含 module 和可选 file、start、options 的对象");
  }
  const module = localModule(manifest, spec.module, at + ".module");
  const start = spec.start === undefined ? undefined : localModule(manifest, spec.start, at + ".start");
  const file = spec.file;
  if (file !== undefined && typeof file !== "string") throw new Error(manifest + " " + at + ".file：需要制品文件名");
  if (spec.options === undefined) return { module, start, file };
  const location = manifest + " " + at + ".options";
  if (!start) throw new Error(location + "：仅在声明 start 时可用");
  const options = asJson(spec.options, location);
  if (!object(options)) throw new Error(location + "：需要 JSON 对象");
  return { module, start, file, options };
}

// 只收集实际挂载目标所属项目的进程入口，与公开命令名无关。
function collectWorkers(owner: ProjectDefinition, workers: Map<string, string>) {
  const { file: manifest, doc } = owner;
  const entries = doc.buildWorkers;
  if (entries === undefined) return;
  if (!object(entries)) throw new Error(manifest + " buildWorkers：需要具名对象");
  for (const [id, path] of Object.entries(entries)) {
    checkName(id, manifest + " buildWorkers");
    const file = localModule(manifest, path, "buildWorkers." + id);
    if (workers.has(id) && workers.get(id) !== file) throw new Error(manifest + "：子进程入口冲突 " + id);
    workers.set(id, file);
  }
}

// 分支内部用静态导入让 Bun 校验导出，运行时仅初始化选中的分支。
async function writeBranch(file: string, code: string) {
  await writeFile(file, code);
  return `import(${quote("./" + basename(file))})`;
}

// 固定请求只在构建时展开并裁剪绑定，预检、槽位、实参和结果交给原运行时。
export async function writeComposition({ entry, main, runtimeModule, embedded, project, locals, providers }: {
  entry: CompositionEntry; main: string; runtimeModule: string; embedded: Set<string>;
  project: ProjectDefinition; locals: Locals; providers: Map<string, ProjectDefinition>;
}) {
  const imports: string[] = [];
  const requests = new Set<string>();
  const bindings = new Map<string, BindingSource>();
  const privateScopes = new Map<string, Locals>();
  const functions = new Map<Locals, Map<string, { run: string; files: Set<string> }>>();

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

  async function plugin(local: Local, locals: Locals, name: string, parents: string[], files?: Set<string>) {
    const { spec, at, owner, alias } = local;
    requireLocal(local, name);
    providers.set(owner.file, owner);
    const base = dirname(owner.file);
    if (alias) embedded.add(alias);
    const unsupported = ["declaration", "native"].find(k => k in spec);
    if (unsupported) throw new Error(at + "：固定组合不支持 " + unsupported);
    const options = await bindingOptions(spec, base, at, owner.limits, owner.version);
    checkSchemas(options, at);
    const { path, member } = moduleParts(typeof spec.module === "string" ? spec.module : "", at);
    const file = resolve(base, path);
    let handler: string;
    if (/\.ya?ml$/i.test(path) && !member) {
      let scope = locals;
      if (local.prefix) {
        // 挂载的组合在提供方的私有绑定表中展开，不借用调用方的同名动作。
        const key = JSON.stringify([owner.file, owner.version]);
        scope = privateScopes.get(key) ?? await compositionBindings(owner, false);
        privateScopes.set(key, scope);
      }
      const run = await fixed(scope, file, !!local.readOnly, parents, local.prefix, files);
      handler = `{default:${run}}`;
    } else {
      if (!/\.[cm]?[jt]s$/i.test(path) || /^https?:/i.test(path)) {
        throw new Error(at + "：固定组合需要本地 JS/TS 函数，可用 # 指定导出");
      }
      handler = modulePlugin(file, member ?? "default");
    }
    return `[${quote(name)}, {...${literal(options)}, plugin:${handler}}]`;
  }

  async function fixed(
    locals: Locals, source: string, readOnly: boolean, parents: string[] = [], prefix = "", files?: Set<string>,
  ): Promise<string> {
    if (parents.includes(source)) throw new Error(source + "：固定组合循环引用");
    const key = JSON.stringify([source, readOnly, prefix]);
    let scoped = functions.get(locals);
    if (!scoped) functions.set(locals, scoped = new Map());
    const known = scoped.get(key);
    if (known) {
      // 判环按请求路径而非作用域。同一文件在别的作用域中可能是当前路径的祖先。
      const cycle = parents.find(file => known.files.has(file));
      if (cycle) throw new Error(cycle + "：固定组合循环引用");
      if (files) for (const file of known.files) files.add(file);
      return known.run;
    }
    requests.add(source);
    const request = await readDocument(source);
    if (!object(request) || "tasks" in request || "variants" in request || "schedule" in request) {
      throw new Error(source + "：固定组合仅支持不带调度的单根 run 请求");
    }
    const [task] = expand(request, locals);
    if (readOnly && task.action !== "input" && !locals.get(task.action)?.readOnly) {
      throw new Error(source + "：只读组合只能调用只读动作 $" + task.action);
    }
    const used = requestBindings(locals, task, source);
    const entries = [];
    const nested = new Set([source]);
    const path = [...parents, source];
    for (const [name, local] of used) entries.push(await plugin(local, locals, name, path, nested));
    // 仅共享函数体；任务、输入绑定和运行表仍在每次调用时创建。
    const run = "fixed" + imports.length;
    imports.push(`const ${run} = (value, ctx) => runFixed(${literal(task)}, value, new Map([${entries.join(",")}]), ctx, ${quote(prefix)}, limits);`);
    scoped.set(key, { run, files: nested });
    if (files) for (const file of nested) files.add(file);
    return run;
  }

  const use = `import {runAction, runFixed, runCommand, writeTerminal} from ${quote(runtimeModule)};`;
  const capacity = (owner: ProjectDefinition) => `const limits = ${owner.limits ? literal(owner.limits) : "undefined"};`;

  async function command({ name, targets }: TreeEntry) {
    const handlers: string[] = [];
    const workers = new Map<string, string>();
    const scopes = new Map<string, Locals>();
    let fileInput = false;
    for (const [key, { target, manifest, version, alias, input }] of targets) {
      if (input === "file") fileInput = true;
      if (alias) embedded.add(alias);
      requests.add(manifest);
      const ref = commandTarget(target, manifest + " exports.cli." + name);
      let scope = scopes.get(manifest);
      if (!scope) {
        const owner = manifest === project.file ? project : await readProjectDefinition(manifest);
        providers.set(manifest, owner);
        collectWorkers(owner, workers);
        scope = owner === project ? locals : await compositionBindings(owner, false);
        scopes.set(manifest, scope);
      }
      const provider = providers.get(manifest);
      if (!provider) throw new Error(manifest + "：缺少命令提供方");
      if (ref.kind !== "action") {
        bindings.set(key, { kind: ref.kind, project: provider.name, version });
      }
      let run: string;
      if (ref.kind === "request") {
        run = await fixed(scope, resolve(dirname(manifest), ref.path), false);
      } else if (ref.kind === "module") {
        const handler = modulePlugin(resolve(dirname(manifest), ref.path), ref.member);
        const binding = `{version:${quote(version)}, plugin:${handler}}`;
        run = `(input, action) => runAction(action, input, new Map([[action, ${binding}]]))`;
      } else {
        const local = scope.get(ref.action);
        if (!local) throw new Error(manifest + "：命令需要本地绑定 " + target);
        if (input === "file" && slotsOf(local).length) {
          throw new Error(manifest + " " + name + "：" + target + " 的 input: file 可能动态指定槽位或回调目标，请改用固定组合");
        }
        bindings.set(key, publicAction(local.owner, local.name));
        const binding = await plugin(local, scope, ref.action, []);
        run = `input => runAction(${quote(ref.action)}, input, new Map([${binding}]), limits)`;
      }
      const branch = main + "." + handlers.length + ".js";
      const load = await writeBranch(branch, [use, capacity(provider), ...imports.splice(0), "export default " + run + ";"].join("\n"));
      functions.clear(); // 下个延迟加载的分支有自己的导入和函数声明。
      // 直接绑定模块时，动作名来自本次调用；命名动作和固定请求保留各自的上下文。
      const args = ref.kind === "module" ? "input, displayName" : "input";
      handlers.push(`[${quote(key)}, async input => (await ${load}).default(${args})]`);
    }
    return { handlers, workers, fileInput };
  }

  if (entry.tree) {
    const { handlers, workers, fileInput } = await command(entry.tree);
    const { name, tree: spec, runtime, launches, defaultCli } = entry.tree;
    const selected = launches ? defaultCli : name;
    const setup: string[] = [];
    if (launches) {
      // 按导出名取启动参数，不能把未知入口默认为第一个声明。
      const args = Object.fromEntries([...launches].map(([key, options]) => [key, options ? [options] : []]));
      setup.push(`const launches = ${literal(args)};`,
        `if (!entry || !Object.hasOwn(launches, entry)) {
          console.error("找不到启动入口：" + (entry || "请指定 JR_INVOKED_AS 或声明 defaultCli"));
          process.exit(1);
        }`);
    }
    const reader = fileInput ? `import {readCommandInput} from ${quote(runtimeModule)};` : "";
    const invoke = `args => runCommand(displayName, ${literal(spec)}, args, invoke${fileInput ? ", readCommandInput" : ""})`;
    if (runtime?.start) {
      const load = await writeBranch(main + ".launch.js", `import {start} from ${quote(runtime.start)}; export default start;`);
      // 入口名属于命令上下文；自定义 start 只接收回调和清单中显式给出的选项。
      const command = defaultCli ? `Object.assign(${invoke}, { defaultCli: ${quote(defaultCli)} })` : invoke;
      const options = launches ? ", ...launches[entry]" : runtime.options ? ", " + literal(runtime.options) : "";
      setup.push(`const {default: start} = await ${load};`,
        `await start(${command}${options});`);
    } else {
      setup.push(`writeTerminal(await (${invoke})(process.argv.slice(2)));`);
    }
    const launch = setup.join("\n");
    const branches = [...workers].map(([id, file]) => `[${quote(id)}, () => import(${quote(file)})]`);
    const dispatch = workers.size ? `if (process.send && process.argv[2] === "--jr-worker") {
  const worker = new Map([${branches.join(",")}]).get(process.argv[3]);
  if (!worker) throw new Error("未知子进程入口");
  await worker();
} else { ${launch} }` : launch;
    await writeFile(main, `${use}${reader}
const entry = process.env.JR_INVOKED_AS || ${quote(selected)};
const displayName = process.env.JR_DISPLAY_NAME || entry;
const handlers = new Map([${handlers.join(",")}]);
function invoke(target, input) {
  return handlers.get(target)(input);
}
${dispatch}`);
  } else {
    // 直接导出的 YAML 动作没有经过 plugin()，同一文件还可能对应多个导出名。
    if (entry.composition === "actions") for (const name of Object.keys(project.actions)) {
      const local = locals.get(name);
      const path = local?.spec.module;
      if (local && typeof path === "string" && resolve(dirname(project.file), path) === entry.source) {
        requireLocal(local, name);
      }
    }
    const run = await fixed(locals, entry.source, entry.readOnly);
    const print = entry.terminal ? "writeTerminal(result)" : "console.log(JSON.stringify(result))";
    const end = entry.composition === "cli" ? "const result = await run(process.argv.slice(2)); " + print : "export default run;";
    await writeFile(main, [use, capacity(project), ...imports, "const run = " + run + ";", end].join("\n"));
  }

  return { requests, bindings };
}
