import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { asJson, checkSchemas, nested } from "@just-run/contracts/bindings";
import { bindingOptions, moduleParts, readDocument } from "@just-run/project/config";
import { selectCommands } from "@just-run/project/commands";
import { publicAction, type BindingSource } from "../declarations/artifact.ts";
import { checkRuntime } from "@just-run/install/release";
import { isPackageRef } from "@just-run/project/references";
import { isDevBinding, readProjectDefinition, type ProjectDefinition } from "@just-run/project";
import { checkName, object, type Binding, type Json, type Task } from "@just-run/contracts";
import { prepareRequest } from "@just-run/dsl/request";
import { commandTarget } from "../cli/target.ts";
import type { CommandTree } from "../cli/mounts.ts";

export type EntryKind = "cli" | "actions";
type Local = Pick<Binding, "slots" | "callbacks" | "opaque" | "readOnly"> & {
  spec: Record<string, unknown>; at: string; owner: ProjectDefinition; alias?: string; prefix: string; name: string;
  environment: ProjectDefinition; missing?: { alias: string; package: string; dev?: boolean };
};

async function localBinding(
  owner: ProjectDefinition, key: string, value: unknown, group: "plugins" | "exports.actions",
  environment: ProjectDefinition, prefix: string, alias?: string,
): Promise<Local> {
  const at = owner.file + " " + group + "." + key;
  checkName(key, at);
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec)) throw new Error(at + "：需要模块声明");
  // 展开和裁剪只需知道回调位置；选中动作后再读取它的外置 Schema。
  const paths = object(spec.callbacks)
    ? Object.fromEntries(Object.keys(spec.callbacks).map(path => [path, {}]))
    : spec.callbacks;
  const options = await bindingOptions({ slots: spec.slots, callbacks: paths, opaque: spec.opaque, readOnly: spec.readOnly },
    dirname(owner.file), at);
  return { at, spec, slots: options.slots, callbacks: options.callbacks, opaque: options.opaque,
    readOnly: options.readOnly, owner, alias, prefix, name: key, environment };
}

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
    // 与项目装配一致：声明 exports 后，外层只能看到显式导出的动作。
    for (const [group, entries] of [["plugins", plugins], ["exports.actions", actions]] as const) {
      if (prefix && group === "plugins" && doc.exports !== undefined) continue;
      for (const [key, value] of Object.entries(entries)) {
        const at = file + " " + group + "." + key;
        checkName(key, at);
        const name = prefix + key;
        const ref = group === "plugins" && refs[key];
        if (ref) {
          const { findProjectSource } = await import("@just-run/project/resolve");
          const source = await findProjectSource(file, key, ref);
          if (!source) {
            if (owner === project && isPackageRef(ref) && ref.optional) continue;
            throw new Error(at + "：可选依赖未安装");
          }
          // 逐别名选源并展开当前声明。只有同一修订的空子图与挂载前缀无关。
          const child = await readProjectDefinition(source.file, "doc" in source ? source.doc : undefined);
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
        locals.set(name, await localBinding(owner, key, value, group, project, prefix, alias));
      }
    }
    return files;
  }
  await collect(project, "", []);
  return locals;
}

type Locals = ReadonlyMap<string, Local>;
export type BindingChoices = Record<string, "include" | "omit">;

export function excludedBinding(at: string, alias: string) {
  return new Error(at + "：开发绑定 " + alias + " 默认不交付，请设置 bindings." + alias + ": include");
}

// 挂载发现会先按锁选源。先检查所选命令是否还需要已排除的绑定，避免把默认排除误报为缺包。
export function checkDevMounts(project: ProjectDefinition, choices?: BindingChoices, names?: Set<string>) {
  if (!Object.keys(project.cli).length || !Object.keys(project.refs).some(alias =>
    isDevBinding(project.plugins[alias]) && choices?.[alias] !== "include")) return;
  for (const alias of selectCommands(project, names).imports.keys()) {
    if (isDevBinding(project.plugins[alias]) && choices?.[alias] !== "include") {
      throw excludedBinding(project.file + " exports.cli", alias);
    }
  }
}

// 独立构建只沿当前入口的目标查找声明。按声明者和别名保留选源，不共享同名包的选版。
export async function buildBindings(project: ProjectDefinition, choices: BindingChoices) {
  const selected = new Map<ProjectDefinition, Map<string, Promise<ProjectDefinition | undefined>>>();
  const identities = new Map<string, Promise<string>>();
  function identity(file: string) {
    const known = identities.get(file);
    if (known) return known;
    const path = realpath(file);
    identities.set(file, path);
    return path;
  }
  function dependency(owner: ProjectDefinition, alias: string) {
    let refs = selected.get(owner);
    if (!refs) selected.set(owner, refs = new Map());
    const known = refs.get(alias);
    if (known) return known;
    const pending = (async () => {
      const { findProjectSource } = await import("@just-run/project/resolve");
      const source = await findProjectSource(owner.file, alias, owner.refs[alias]);
      return source && readProjectDefinition(source.file, source.doc);
    })();
    refs.set(alias, pending);
    return pending;
  }
  const omittedSources = new Map<string, string | undefined>();
  const requiredSources = new Map<string, string>();
  for (const [alias, choice] of Object.entries(choices)) {
    const ref = project.refs[alias];
    const spec = project.plugins[alias];
    const at = project.file + " plugins." + alias;
    if (!Object.hasOwn(project.plugins, alias)) throw new Error(at + "：未知绑定 " + alias);
    if (choice !== "include" && choice !== "omit") throw new Error(at + "：需要 include 或 omit");
    if (isDevBinding(spec)) {
      if (choice === "include" && ref && !await dependency(project, alias)) throw new Error(at + "：选入的依赖未安装");
      continue;
    }
    if (!ref) throw new Error(at + "：只能选择开发绑定或可选包绑定");
    if (choice === "omit") {
      if (!isPackageRef(ref) || !ref.optional) throw new Error(at + "：只能省略声明为 optional 的包绑定 " + alias);
      // 省略只需要实体位置来查共享来源，不展开未选择的项目声明。
      const { findProjectSource } = await import("@just-run/project/resolve");
      const source = await findProjectSource(project.file, alias, ref);
      omittedSources.set(alias, source && await identity(source.file));
    } else if (!await dependency(project, alias)) {
      throw new Error(at + "：要求携带的可选依赖 " + (isPackageRef(ref) ? ref.package : alias) + " 未安装");
    }
  }

  async function locate(
    environment: ProjectDefinition, owner: ProjectDefinition, name: string, prefix: string,
    parents: string[], source: string,
  ): Promise<Local | undefined> {
    const path = await identity(owner.file);
    if (parents.includes(path)) throw new Error("项目循环依赖：" + [...parents, path].join(" -> "));
    checkRuntime(owner.doc.runtime, owner.file);
    let found: Local | undefined;
    let excluded: string | undefined;
    const unavailable: { at: string; alias: string; package: string; omitted: boolean }[] = [];
    function add(binding: Local) {
      if (found) throw new Error(source + "：最终名称冲突 $" + prefix + name + "（" + found.at + "、" + binding.at + "）");
      found = binding;
    }
    if (Object.hasOwn(owner.actions, name)) add(await localBinding(owner, name, owner.actions[name], "exports.actions", environment, prefix));
    if (!prefix || owner.doc.exports === undefined) {
      if (Object.hasOwn(owner.plugins, name) && !Object.hasOwn(owner.refs, name)) {
        const dev = isDevBinding(owner.plugins[name]);
        if (dev && (owner !== project || choices[name] !== "include")) excluded = name;
        else add(await localBinding(owner, name, owner.plugins[name], "plugins", environment, prefix, dev ? name : undefined));
      }
      // 按请求名的分段定位已声明的依赖；只有真正解析出目标才参与名称冲突。
      const chain = [...parents, path];
      const aliases = [name];
      for (let end = name.indexOf("."); end !== -1; end = name.indexOf(".", end + 1)) aliases.push(name.slice(0, end));
      for (const alias of aliases) {
        const ref = owner.refs[alias];
        if (!ref) continue;
        const at = owner.file + " plugins." + alias;
        if (isDevBinding(owner.plugins[alias]) && (owner !== project || choices[alias] !== "include")) {
          if (isPackageRef(ref) && ref.optional && owner === project) {
            unavailable.push({ at, alias, package: ref.package, omitted: true });
            continue;
          }
          excluded ??= alias;
          continue;
        }
        const omitted = owner === project && omittedSources.has(alias);
        const child = omitted ? undefined : await dependency(owner, alias);
        if (!child) {
          if (isPackageRef(ref)) unavailable.push({ at, alias, package: ref.package, omitted });
          continue;
        }
        const member = name === alias ? child.defaultAction : name.slice(alias.length + 1);
        if (!member) continue;
        const target = await locate(environment, child, member, prefix + alias + ".", chain, source);
        if (!target && name === alias) throw new Error(at + "：缺少默认动作 " + member);
        if (!target) continue;
        add(prefix ? target : { ...target, alias });
        if (omittedSources.size && !target.missing) {
          requiredSources.set(await identity(child.file), source + " $" + prefix + name + " 经由 " + at);
        }
      }
    }
    if (found) return found;
    if (excluded) throw excludedBinding(source + " $" + prefix + name + " " + owner.file, excluded);
    if (!unavailable.length) return;
    if (unavailable.length > 1) throw new Error(source + "：无法确定 $" + prefix + name + " 的可选绑定：" + unavailable.map(item => item.at).join("、"));
    const { alias, package: pkg, at, omitted } = unavailable[0];
    if (!omitted) throw new Error(source + "：可选依赖 " + alias + "（" + pkg + "）未安装，独立构建要求带齐；" + at);
    return { spec: {}, at, owner, environment, prefix, name, missing: { alias, package: pkg, dev: isDevBinding(owner.plugins[alias]) } };
  }
  return {
    omittedSources, requiredSources,
    resolve: (owner: ProjectDefinition, name: string, source: string) => locate(owner, owner, name, "", [], source),
    async mount(alias: string, manifest: string, at: string) {
      if (isDevBinding(project.plugins[alias]) && choices[alias] !== "include") throw excludedBinding(at, alias);
      if (omittedSources.has(alias)) throw new Error(at + "：命令目标与省略的可选绑定 " + alias + " 冲突");
      if (omittedSources.size) {
        requiredSources.set(await identity(manifest), at);
        const owner = await dependency(project, alias);
        if (owner) requiredSources.set(await identity(owner.file), at);
      }
    },
  };
}

type BuildBindings = Awaited<ReturnType<typeof buildBindings>>;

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
  function visit(name: string, input?: Json, callback = false) {
    if (name === "input") return;
    const local = locals.get(name);
    if (!local) throw new Error(source + "：固定组合需要本地绑定 $" + name);
    if (local.missing && !callback) {
      if (local.missing.dev) throw excludedBinding(source + " $" + name, local.missing.alias);
      throw new Error(source + "：必需路径 $" + name + " 与省略的可选绑定 " + local.missing.alias + " 冲突");
    }
    used.set(name, local);
    // 回调只绑定目标，{} 不是可以继续展开的实参。
    if (input === undefined) return;
    for (const call of nested(local, input).values()) visit(call.action, call.callback ? undefined : call.input, !!call.callback);
  }
  visit(task.action, task.input);
  return used;
}

type CommandRuntime = { module: string; file?: string; start?: string; options?: Record<string, unknown> };
export type TreeEntry = CommandTree & {
  name: string; runtime?: CommandRuntime;
  settings?: { declaration: Record<string, Json>; provider?: string };
  launches?: Map<string, Record<string, unknown> | undefined>; defaultCli?: string;
};
export type CompositionEntry = {
  source: string; composition?: EntryKind; tree?: TreeEntry; readOnly: boolean; terminal?: boolean; actionNames?: string[];
};

const quote = JSON.stringify;
const sourceMessage = (name: string, pkg: string) => "回调 $" + name + "：可选依赖 " + pkg + " 已省略";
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
export async function writeComposition({ entry, main, runtimeModule, embedded, project, locals, selection, providers }: {
  entry: CompositionEntry; main: string; runtimeModule: string; embedded: Set<string>;
  project: ProjectDefinition; providers: Map<string, ProjectDefinition>;
} & ({ locals: Locals; selection?: never } | { selection: BuildBindings; locals?: never })) {
  const imports: string[] = [];
  const requests = new Set<string>();
  const bindings = new Map<string, BindingSource>();
  const omitted = new Set<string>();
  type Scope = (name: string, source: string) => Promise<Local | undefined>;
  const scopes = new Map<ProjectDefinition, Scope>();
  const functions = new Map<Scope, Map<string, { run: string; files: Set<string> }>>();
  async function scopeFor(owner: ProjectDefinition) {
    const known = scopes.get(owner);
    if (known) return known;
    const table = selection ? undefined : owner === project ? locals : await compositionBindings(owner, false);
    const scope: Scope = selection
      ? (name, source) => selection.resolve(owner, name, source)
      : async name => table?.get(name);
    scopes.set(owner, scope);
    return scope;
  }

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

  async function plugin(local: Local, locals: Scope, name: string, parents: string[], files?: Set<string>) {
    const { spec, at, owner, alias } = local;
    if (local.missing) {
      omitted.add(local.missing.alias);
      const message = sourceMessage(name, local.missing.package);
      return `[${quote(name)}, {version:"unavailable", unavailable:${literal(local.missing)}, plugin:{default:() => {throw new Error(${quote(message)})}}}]`;
    }
    requireLocal(local, name);
    providers.set(owner.file, owner);
    const base = dirname(owner.file);
    if (alias && local.environment === project) embedded.add(alias);
    const unsupported = ["declaration", "native"].find(k => k in spec);
    if (unsupported) throw new Error(at + "：固定组合不支持 " + unsupported);
    const options = await bindingOptions(spec, base, at, owner.limits, owner.version);
    checkSchemas(options, at);
    const { path, member } = moduleParts(typeof spec.module === "string" ? spec.module : "", at);
    const file = resolve(base, path);
    let handler: string;
    if (/\.ya?ml$/i.test(path) && !member) {
      if (local.prefix) {
        // 挂载的组合在提供方的私有绑定表中展开，不借用调用方的同名动作。
        locals = await scopeFor(owner);
      }
      const run = await fixed(locals, file, !!local.readOnly, parents, local.prefix, files);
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
    scope: Scope, source: string, readOnly: boolean, parents: string[] = [], prefix = "", files?: Set<string>,
  ): Promise<string> {
    if (parents.includes(source)) throw new Error(source + "：固定组合循环引用");
    const key = JSON.stringify([source, readOnly, prefix]);
    let scoped = functions.get(scope);
    if (!scoped) functions.set(scope, scoped = new Map());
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
    const prepare = prepareRequest(request, { deferUnknown: true });
    const locals = new Map<string, Local>();
    const slots = new Map<string, Pick<Local, "slots" | "callbacks" | "opaque">>([["input", {}]]);
    let expanded = prepare(slots);
    while (expanded.pending) {
      for (const name of expanded.pending) {
        const local = await scope(name, source);
        if (!local) throw new Error(source + "：固定组合需要本地绑定 $" + name);
        locals.set(name, local);
        slots.set(name, local);
      }
      expanded = prepare(slots);
    }
    const [task] = expanded.tasks;
    if (readOnly && task.action !== "input" && !locals.get(task.action)?.readOnly) {
      throw new Error(source + "：只读组合只能调用只读动作 $" + task.action);
    }
    const used = requestBindings(locals, task, source);
    const entries = [];
    const nested = new Set([source]);
    const path = [...parents, source];
    for (const [name, local] of used) entries.push(await plugin(local, scope, name, path, nested));
    // 仅共享函数体；任务、输入绑定和运行表仍在每次调用时创建。
    const run = "fixed" + imports.length;
    imports.push(`const ${run} = (value, ctx) => runFixed(${literal(task)}, value, new Map([${entries.join(",")}]), ctx, ${quote(prefix)}, limits);`);
    scoped.set(key, { run, files: nested });
    if (files) for (const file of nested) files.add(file);
    return run;
  }

  const use = entry.tree
    ? `import {runAction, runFixed, runCommand, writeTerminal} from ${quote(runtimeModule)};`
    : `import {runFixed, execute, writeTerminal} from ${quote(runtimeModule)};`;
  const capacity = (owner: ProjectDefinition) => `const limits = ${owner.limits ? literal(owner.limits) : "undefined"};`;

  async function command({ name, targets }: TreeEntry) {
    const handlers: string[] = [];
    const workers = new Map<string, string>();
    const environments = new Map<string, { owner: ProjectDefinition; scope: Scope }>();
    for (const [key, { target, manifest, version, alias }] of targets) {
      if (alias) {
        await selection?.mount(alias, manifest, manifest + " exports.cli." + name + " " + target);
        embedded.add(alias);
      }
      requests.add(manifest);
      const ref = commandTarget(target, manifest + " exports.cli." + name);
      let environment = environments.get(manifest);
      if (!environment) {
        const owner = manifest === project.file ? project : await readProjectDefinition(manifest);
        providers.set(manifest, owner);
        collectWorkers(owner, workers);
        environment = { owner, scope: await scopeFor(owner) };
        environments.set(manifest, environment);
      }
      const { owner: provider, scope } = environment;
      if (ref.kind !== "action") {
        bindings.set(key, { kind: ref.kind, project: provider.name, version });
      }
      let run: string;
      let args: string;
      if (ref.kind === "request") {
        // 固定组合的第二个参数是父动作上下文，不接收命令上下文。
        run = await fixed(scope, resolve(dirname(manifest), ref.path), false);
        args = "input";
      } else if (ref.kind === "module") {
        const handler = modulePlugin(resolve(dirname(manifest), ref.path), ref.member);
        const binding = `{version:${quote(version)}, plugin:${handler}}`;
        run = `(input, cli, action) => runAction(action, input, new Map([[action, ${binding}]]), undefined, cli)`;
        args = "input, cli, displayName";
      } else {
        const local = await scope(ref.action, manifest + " exports.cli." + name);
        if (!local) throw new Error(manifest + "：命令需要本地绑定 " + target);
        if (local.missing?.dev) throw excludedBinding(manifest + " " + target, local.missing.alias);
        if (local.missing) throw new Error(manifest + "：必需路径 " + target + " 与省略的可选绑定 " + local.missing.alias + " 冲突");
        bindings.set(key, publicAction(local.owner, local.name));
        const binding = await plugin(local, scope, ref.action, []);
        run = `(input, cli) => runAction(${quote(ref.action)}, input, new Map([${binding}]), limits, cli)`;
        args = "input, cli";
      }
      const branch = main + "." + handlers.length + ".js";
      const load = await writeBranch(branch, [use, capacity(provider), ...imports.splice(0), "export default " + run + ";"].join("\n"));
      functions.clear(); // 下个延迟加载的分支有自己的导入和函数声明。
      handlers.push(`[${quote(key)}, async (input, cli) => (await ${load}).default(${args})]`);
    }
    return { handlers, workers };
  }

  if (entry.tree) {
    const { handlers, workers } = await command(entry.tree);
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
    const invoke = `args => runCommand(displayName, ${literal(spec)}, args, invoke)`;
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
    await writeFile(main, `${use}
const entry = process.env.JR_INVOKED_AS || ${quote(selected)};
const displayName = process.env.JR_DISPLAY_NAME || entry;
const handlers = new Map([${handlers.join(",")}]);
function invoke(target, input, cli) {
  return handlers.get(target)(input, cli);
}
${dispatch}`);
  } else {
    // 直接导出的 YAML 动作没有经过 plugin()，同一文件还可能对应多个导出名。
    if (entry.composition === "actions") for (const name of entry.actionNames ?? []) {
      requireLocal(await localBinding(project, name, project.actions[name], "exports.actions", project, ""), name);
    }
    const run = await fixed(await scopeFor(project), entry.source, entry.readOnly);
    const output = entry.terminal ? "terminal" : "json";
    const end = entry.composition === "cli"
      ? `writeTerminal(await execute("${output}", () => run(process.argv.slice(2))));`
      : "export default run;";
    await writeFile(main, [use, capacity(project), ...imports, "const run = " + run + ";", end].join("\n"));
  }

  return { requests, bindings, omitted };
}
