import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { nested } from "@just-run/contracts/slots";
import { checkSchemas } from "@just-run/schema";
import { bindingOptions } from "@just-run/actions/read";
import { localModule, type CommandRuntime } from "@just-run/declarations/command-runtime";
import { moduleParts } from "@just-run/contracts";
import { readDocument } from "@just-run/dsl/document";
import { selectCommands } from "@just-run/declarations/commands";
import { checkCommandRuntime } from "@just-run/declarations/discovery";
import { selectAction } from "@just-run/declarations/resolution";
import { publicAction, type BindingSource } from "@just-run/declarations/artifact";
import { checkRuntime } from "@just-run/sources/release";
import { isPackageRef } from "@just-run/sources/references";
import { isDevBinding, readAll, type FullManifest } from "@just-run/declarations/manifest";
import { checkName, object, type Binding, type Json, type Task } from "@just-run/contracts";
import { commandTarget, type CommandTree } from "@just-run/cli/mounts";
import { commandPath } from "@just-run/cli/syntax";
import { callCommand } from "@just-run/cli/context";

export { deliveryFragments } from "./fragments.ts";

export type EntryKind = "cli" | "actions";
type Candidate = {
  spec: Record<string, unknown>; at: string; owner: FullManifest; alias?: string; name: string;
  environment: FullManifest;
  missing?: { alias: string; package: string; dev?: boolean };
};
type Local = Candidate & { options: Omit<Binding, "plugin"> };

function localBinding(
  owner: FullManifest, name: string, group: "plugins" | "exports.actions", environment = owner, alias?: string,
): Candidate {
  const at = owner.file + " " + group + "." + name;
  checkName(name, at);
  const value = (group === "plugins" ? owner.plugins : owner.actions)[name];
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec)) throw new Error(at + "：需要模块声明");
  return { at, spec, owner, alias, name, environment };
}

type Locals = ReadonlyMap<string, Local>;
export type BindingChoices = Record<string, "include" | "omit">;

// 整组挂载会让 DSL 保留 $merge。按公开名定位显式签名和原值，重名仍由发现层判断。
export function localCommands({ cli, file }: FullManifest, names?: Set<string>) {
  const local = new Map<string, { signature: string; value: Json }>();
  function collect(table: Json) {
    if (!object(table)) return;
    if (Array.isArray(table.$merge)) return table.$merge.forEach(collect);
    for (const signature of Object.keys(table)) {
      const [name] = commandPath(signature, file + " exports.cli").words;
      if (!names || names.has(name)) local.set(name, { signature, value: table[signature] });
    }
  }
  if (names?.size !== 0) collect(cli);
  return local;
}

export function excludedBinding(at: string, alias: string) {
  return new Error(at + "：开发绑定 " + alias + " 默认不交付，请设置 bindings." + alias + ": include");
}

// 挂载发现会先按锁选源。先检查所选命令是否还需要已排除的绑定，避免把默认排除误报为缺包。
export function checkDevMounts(definition: FullManifest, choices?: BindingChoices, names?: Set<string>) {
  if (names ? !names.size : !Object.keys(definition.cli).length) return;
  if (!Object.keys(definition.refs).some(alias =>
    isDevBinding(definition.plugins[alias]) && choices?.[alias] !== "include")) return;
  for (const alias of selectCommands(definition, names).imports.keys()) {
    if (isDevBinding(definition.plugins[alias]) && choices?.[alias] !== "include") {
      throw excludedBinding(definition.file + " exports.cli", alias);
    }
  }
}

// 独立构建只沿当前入口的目标查找声明。按声明者和别名保留选源，不共享同名包的选版。
export async function buildBindings(definition: FullManifest, choices: BindingChoices) {
  const selected = new Map<FullManifest, Map<string, Promise<FullManifest | undefined>>>();
  const identities = new Map<string, Promise<string>>();
  function identity(file: string) {
    const known = identities.get(file);
    if (known) return known;
    const path = realpath(file);
    identities.set(file, path);
    return path;
  }
  function dependency(owner: FullManifest, alias: string) {
    let refs = selected.get(owner);
    if (!refs) selected.set(owner, refs = new Map());
    const known = refs.get(alias);
    if (known) return known;
    const pending = (async () => {
      const { findDependencySource } = await import("@just-run/sources/resolve");
      const source = await findDependencySource(owner.file, alias, owner.refs[alias]);
      return source && readAll(source.file, source.doc);
    })();
    refs.set(alias, pending);
    return pending;
  }
  const omittedSources = new Map<string, string | undefined>();
  const requiredSources = new Map<string, string>();
  for (const [alias, choice] of Object.entries(choices)) {
    const ref = definition.refs[alias];
    const spec = definition.plugins[alias];
    const at = definition.file + " plugins." + alias;
    if (!Object.hasOwn(definition.plugins, alias)) throw new Error(at + "：未知绑定 " + alias);
    if (choice !== "include" && choice !== "omit") throw new Error(at + "：需要 include 或 omit");
    if (isDevBinding(spec)) {
      if (choice === "include" && ref && !await dependency(definition, alias)) throw new Error(at + "：选入的依赖未安装");
      continue;
    }
    if (!ref) throw new Error(at + "：只能选择开发绑定或可选包绑定");
    if (choice === "omit") {
      if (!isPackageRef(ref) || !ref.optional) throw new Error(at + "：只能省略声明为 optional 的包绑定 " + alias);
      // 省略只需要实体位置来查共享来源，不展开未选择的项目声明。
      const { findDependencySource } = await import("@just-run/sources/resolve");
      const source = await findDependencySource(definition.file, alias, ref);
      omittedSources.set(alias, source && await identity(source.file));
    } else if (!await dependency(definition, alias)) {
      throw new Error(at + "：要求携带的可选依赖 " + (isPackageRef(ref) ? ref.package : alias) + " 未安装");
    }
  }

  async function locate(owner: FullManifest, name: string, source: string): Promise<Candidate | undefined> {
    let found: Candidate | undefined;
    let excluded: string | undefined;
    const unavailable: { at: string; alias: string; package: string; omitted: boolean }[] = [];
    function add(binding: Candidate) {
      if (found) throw new Error(source + "：最终名称冲突 $" + name + "（" + found.at + "、" + binding.at + "）");
      found = binding;
    }
    if (Object.hasOwn(owner.actions, name)) add(localBinding(owner, name, "exports.actions"));
    if (Object.hasOwn(owner.plugins, name) && !Object.hasOwn(owner.refs, name)) {
      const dev = isDevBinding(owner.plugins[name]);
      if (dev && (owner !== definition || choices[name] !== "include")) excluded = name;
      else add(localBinding(owner, name, "plugins", owner, dev ? name : undefined));
    }
    // 别名和公开动作名都可含点。逐一核对直接依赖，但不沿它的私有绑定继续查找。
    const aliases = [name];
    for (let end = name.indexOf("."); end !== -1; end = name.indexOf(".", end + 1)) aliases.push(name.slice(0, end));
    for (const alias of aliases) {
      const ref = owner.refs[alias];
      if (!ref) continue;
      const at = owner.file + " plugins." + alias;
      if (isDevBinding(owner.plugins[alias]) && (owner !== definition || choices[alias] !== "include")) {
        if (isPackageRef(ref) && ref.optional && owner === definition) {
          unavailable.push({ at, alias, package: ref.package, omitted: true });
          continue;
        }
        excluded ??= alias;
        continue;
      }
      const omitted = owner === definition && omittedSources.has(alias);
      const child = omitted ? undefined : await dependency(owner, alias);
      if (!child) {
        if (isPackageRef(ref)) unavailable.push({ at, alias, package: ref.package, omitted });
        continue;
      }
      const member = name === alias ? child.defaultAction : name.slice(alias.length + 1);
      if (!member || !Object.hasOwn(child.actions, member)) continue;
      add(localBinding(child, member, "exports.actions", owner, alias));
      if (omittedSources.size) requiredSources.set(await identity(child.file), source + " $" + name + " 经由 " + at);
    }
    if (found && !unavailable.some(item => !item.omitted)) return found;
    if (excluded) throw excludedBinding(source + " $" + name + " " + owner.file, excluded);
    if (!unavailable.length) return;
    if (found || unavailable.length > 1) throw new Error(source + "：无法确定 $" + name + " 的可选绑定：" + unavailable.map(item => item.at).join("、"));
    const { alias, package: pkg, at, omitted } = unavailable[0];
    if (!omitted) throw new Error(source + "：可选依赖 " + alias + "（" + pkg + "）未安装，独立构建要求带齐；" + at);
    return { spec: {}, at, owner, environment: owner, name,
      missing: { alias, package: pkg, dev: isDevBinding(owner.plugins[alias]) } };
  }
  return {
    omittedSources, requiredSources,
    // 单独交付动作也要判重，契约由写入制品的 actionMetadata 读取。
    async checkExport(name: string) {
      await locate(definition, name, definition.file);
    },
    async resolve(owner: FullManifest, name: string, source: string): Promise<Local | undefined> {
      checkRuntime(owner.doc.runtime, owner.file);
      const found = await locate(owner, name, source);
      if (!found) return;
      if (found.missing) return { ...found, options: { version: "unavailable" } };
      // 先排除别名歧义，再点查唯一命中的契约。提供方负责检查自身的公开与私有重名。
      const options = found.owner === owner
        ? await bindingOptions(found.spec, dirname(owner.file), found.at, owner.limits, owner.version)
        : (await selectAction(found.owner, found.name, { consumer: owner.file })).settings;
      return { ...found, options };
    },
    async mount(alias: string, manifest: string, at: string) {
      if (isDevBinding(definition.plugins[alias]) && choices[alias] !== "include") throw excludedBinding(at, alias);
      if (omittedSources.has(alias)) throw new Error(at + "：命令目标与省略的可选绑定 " + alias + " 冲突");
      if (omittedSources.size) {
        requiredSources.set(await identity(manifest), at);
        const owner = await dependency(definition, alias);
        if (owner) requiredSources.set(await identity(owner.file), at);
      }
    },
  };
}

type BuildBindings = Awaited<ReturnType<typeof buildBindings>>;

// 只检查实际内联的动作。依赖可在调用环境按别名部署，也可能在声明处已要求托管。
function requireLocal({ spec, at, environment, owner, name }: Candidate, target: string) {
  function check(definition: FullManifest, action: string) {
    const table = definition.doc.deployment;
    if (table === undefined) return;
    const location = definition.file + " deployment";
    if (!object(table)) throw new Error(location + "：需要按动作名绑定的对象，请改用 openActions()");
    if (Object.hasOwn(table, action)) {
      throw new Error(location + "." + action + "：固定组合不能内联托管动作，请改用 openActions()");
    }
  }
  check(environment, target);
  if (owner !== environment) check(owner, name);
  if (spec.hosted !== undefined && typeof spec.hosted !== "boolean") throw new Error(at + ".hosted：需要布尔值");
  if (spec.hosted) throw new Error(at + ".hosted：固定组合不能内联托管动作，请改用 openActions()");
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
    for (const call of nested(local.options, input).values()) visit(call.action, call.callback ? undefined : call.input, !!call.callback);
  }
  visit(task.action, task.input);
  return used;
}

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

// 只收集实际挂载目标所属项目的进程入口，与公开命令名无关。
function collectWorkers(owner: FullManifest, workers: Map<string, string>) {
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
export async function writeComposition({ entry, main, runtimeModule, embedded, definition, published = definition, selection, providers }: {
  entry: CompositionEntry; main: string; runtimeModule: string; embedded: Set<string>;
  definition: FullManifest; selection: BuildBindings; providers: Map<string, FullManifest>;
  published?: Parameters<typeof publicAction>[0];
}) {
  const imports: string[] = [];
  const requests = new Set<string>();
  const bindings = new Map<string, BindingSource>();
  const omitted = new Set<string>();
  const functions = new Map<FullManifest, Map<string, { run: string; files: Set<string> }>>();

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

  async function plugin(local: Local, name: string, parents: string[], files?: Set<string>) {
    const { spec, at, owner, alias, options } = local;
    if (local.missing) {
      omitted.add(local.missing.alias);
      const message = sourceMessage(name, local.missing.package);
      return `[${quote(name)}, {version:"unavailable", unavailable:${literal(local.missing)}, plugin:{default:() => {throw new Error(${quote(message)})}}}]`;
    }
    requireLocal(local, name);
    providers.set(owner.file, owner);
    const base = dirname(owner.file);
    if (alias && local.environment === definition) embedded.add(alias);
    const unsupported = ["declaration", "native"].find(k => k in spec);
    if (unsupported) throw new Error(at + "：固定组合不支持 " + unsupported);
    checkSchemas(options, at);
    const { path, member } = moduleParts(typeof spec.module === "string" ? spec.module : "", at);
    const file = resolve(base, path);
    let handler: string;
    if (/\.ya?ml$/i.test(path) && !member) {
      // 组合回到声明项目，能用它的私有绑定，不借用调用方的同名动作。
      const prefix = local.environment === owner ? "" : alias + ".";
      const run = await fixed(owner, file, !!options.readOnly, parents, prefix, files);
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
    owner: FullManifest, source: string, readOnly: boolean, parents: string[] = [], prefix = "", files?: Set<string>,
  ): Promise<string> {
    if (parents.includes(source)) throw new Error(source + "：固定组合循环引用");
    const key = JSON.stringify([source, readOnly, prefix]);
    let scoped = functions.get(owner);
    if (!scoped) functions.set(owner, scoped = new Map());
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
    const { prepareRequest } = await import("@just-run/dsl/request");
    const prepare = prepareRequest(request, { deferUnknown: true });
    const locals = new Map<string, Local>();
    const slots = new Map<string, Pick<Binding, "slots" | "callbacks" | "opaque">>([["input", {}]]);
    let expanded = prepare(slots);
    while (expanded.pending) {
      for (const name of expanded.pending) {
        const local = await selection.resolve(owner, name, source);
        if (!local) throw new Error(source + "：固定组合需要本地绑定 $" + name);
        locals.set(name, local);
        slots.set(name, local.options);
      }
      expanded = prepare(slots);
    }
    const [task] = expanded.tasks;
    if (readOnly && task.action !== "input" && !locals.get(task.action)?.options.readOnly) {
      throw new Error(source + "：只读组合只能调用只读动作 $" + task.action);
    }
    const used = requestBindings(locals, task, source);
    const entries = [];
    const nested = new Set([source]);
    const path = [...parents, source];
    for (const [name, local] of used) entries.push(await plugin(local, name, path, nested));
    // 仅共享函数体；任务、输入绑定和运行表仍在每次调用时创建。
    const run = "fixed" + imports.length;
    imports.push(`const ${run} = (value, ctx) => runFixed(${literal(task)}, value, new Map([${entries.join(",")}]), ctx, ${quote(prefix)}, limits);`);
    scoped.set(key, { run, files: nested });
    if (files) for (const file of nested) files.add(file);
    return run;
  }

  const use = entry.tree
    ? `import {runAction, runFixed} from ${quote(runtimeModule)};`
    : `import {runFixed, execute, writeTerminal} from ${quote(runtimeModule)};`;
  const capacity = (owner: FullManifest) => `const limits = ${owner.limits ? literal(owner.limits) : "undefined"};`;

  async function command({ name, targets }: TreeEntry) {
    const handlers: string[] = [];
    let hasModule = false;
    const workers = new Map<string, string>();
    const environments = new Map<string, FullManifest>();
    for (const [key, command] of targets) {
      checkCommandRuntime(command);
      const { target, manifest, version, alias } = command;
      if (alias) {
        await selection.mount(alias, manifest, manifest + " exports.cli." + name + " " + target);
        embedded.add(alias);
      }
      requests.add(manifest);
      const ref = commandTarget(target, manifest + " exports.cli." + name);
      let provider = environments.get(manifest);
      if (!provider) {
        provider = manifest === definition.file ? definition : await readAll(manifest);
        providers.set(manifest, provider);
        collectWorkers(provider, workers);
        environments.set(manifest, provider);
      }
      if (ref.kind !== "action") {
        bindings.set(key, { kind: ref.kind, provider: provider.name, version });
      }
      const branch = main + "." + handlers.length + ".js";
      if (ref.kind === "module") {
        const file = resolve(dirname(manifest), ref.path);
        const load = await writeBranch(branch, `export { ${quote(ref.member)} as default } from ${quote(file)};`);
        const label = quote(basename(file) + "#" + ref.member);
        hasModule = true;
        handlers.push(`[${quote(key)}, async (input, cli) => callCommand((await ${load}).default, displayName, input, cli, ${label})]`);
        continue;
      }
      let run: string;
      let args: string;
      if (ref.kind === "request") {
        // 固定组合的第二个参数是父动作上下文，不接收命令上下文。
        run = await fixed(provider, resolve(dirname(manifest), ref.path), false);
        args = "input";
      } else {
        const local = await selection.resolve(provider, ref.action, manifest + " exports.cli." + name);
        if (!local) throw new Error(manifest + "：命令需要本地绑定 " + target);
        if (local.missing?.dev) throw excludedBinding(manifest + " " + target, local.missing.alias);
        if (local.missing) throw new Error(manifest + "：必需路径 " + target + " 与省略的可选绑定 " + local.missing.alias + " 冲突");
        bindings.set(key, publicAction(local.owner === definition ? published : local.owner, local.name));
        const binding = await plugin(local, ref.action, []);
        run = `(input, cli) => runAction(${quote(ref.action)}, input, new Map([${binding}]), limits, cli)`;
        args = "input, cli";
      }
      const load = await writeBranch(branch, [use, capacity(provider), ...imports.splice(0), "export default " + run + ";"].join("\n"));
      functions.clear(); // 下个延迟加载的分支有自己的导入和函数声明。
      handlers.push(`[${quote(key)}, async (input, cli) => (await ${load}).default(${args})]`);
    }
    return { handlers, workers, hasModule };
  }

  if (entry.tree) {
    const { handlers, workers, hasModule } = await command(entry.tree);
    const { name, tree: spec, runtime, launches, defaultCli } = entry.tree;
    const selected = launches ? defaultCli : name;
    const setup: string[] = [];
    if (launches || runtime?.start) {
      const entries = launches ?? new Map([[name, runtime?.options]]);
      const args = Object.fromEntries([...entries].map(([key, options]) => [key, options ? [options] : []]));
      setup.push(`const launches = ${literal(args)};`);
    }
    if (launches) {
      // 按导出名取启动参数，不能把未知入口默认为第一个声明。
      setup.push(`if (!entry || !Object.hasOwn(launches, entry)) {
          console.error("找不到启动入口：" + (entry || "请指定 JR_INVOKED_AS 或声明 defaultCli"));
          process.exit(1);
        }`);
    }
    const invoke = `args => runCommand(displayName, ${literal(spec)}, args, invoke)`;
    if (runtime?.start) {
      const load = await writeBranch(main + ".launch.js", `import {start} from ${quote(runtime.start)}; export default start;`);
      // 装配方只提供本文件支持的启动方式；各 start 自行解释选项。单入口不按调用名切换。
      const context = defaultCli ? `defaultCli: ${quote(defaultCli)}, ` : "";
      const command = `Object.assign(${invoke}, { ${context}standalone: { file: import.meta.filename, options: name => launches[name]?.[0] } })`;
      const options = launches ? "entry" : quote(name);
      setup.push(`const {default: start} = await ${load};`,
        `await start(${command}, ...launches[${options}]);`);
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
    await writeFile(main, `import {runCommand, writeTerminal} from ${quote(runtimeModule)};
${hasModule ? "const callCommand = " + callCommand + ";" : ""}
const entry = process.env.JR_INVOKED_AS || ${quote(selected)};
const displayName = process.env.JR_DISPLAY_NAME || entry;
// 保留与已安装启动器约定的进程间变量。
const forwarded = process.env.JR_CLI_PROJECT;
delete process.env.JR_CLI_PROJECT;
const parent = process.ppid + ":";
const consumerDir = forwarded?.startsWith(parent) && forwarded.slice(parent.length);
const handlers = new Map([${handlers.join(",")}]);
function invoke(target, input, cli) {
  return handlers.get(target)(input, consumerDir ? {...cli, consumerDir} : cli);
}
${dispatch}`);
  } else {
    // 直接导出的 YAML 动作没有经过 plugin()，同一文件还可能对应多个导出名。
    if (entry.composition === "actions") for (const name of entry.actionNames ?? []) {
      requireLocal(localBinding(definition, name, "exports.actions"), name);
    }
    const run = await fixed(definition, entry.source, entry.readOnly);
    const output = entry.terminal ? "terminal" : "json";
    const end = entry.composition === "cli"
      ? `writeTerminal(await execute("${output}", () => run(process.argv.slice(2))));`
      : "export default run;";
    await writeFile(main, [use, capacity(definition), ...imports, "const run = " + run + ";", end].join("\n"));
  }

  return { requests, bindings, omitted };
}
