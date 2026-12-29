import { lstatSync } from "node:fs";
import { appendFile, copyFile, mkdir, mkdtemp, mkdtempDisposable, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { deflateSync, inflateSync } from "node:zlib";
import { checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { stringify } from "yaml";
import { parseAction } from "@just-run/actions/read";
import { digest } from "@just-run/contracts/json";
import { checkSchemas } from "@just-run/schema";
import { fileSha256 } from "@just-run/paths/fingerprint";
import { commandRuntime } from "@just-run/declarations/command-runtime";
import { entryInfo } from "@just-run/sources/metadata";
import { moduleParts } from "@just-run/contracts";
import { documentValue, readJson } from "@just-run/dsl/document";
import { readManifest } from "@just-run/declarations/manifest";
import {
  checkArtifactPaths, checkRuntime, commandName, document, exactVersion, readDeliveryDocumentation,
  readDeliveryPortable, releaseMetadata, resolveRelease, type DeliveryDocumentation,
} from "@just-run/sources/release";
import { address } from "@just-run/paths/location";
import { dependencies, isPackageRef } from "@just-run/sources/references";
import { layers, type BindingSource } from "@just-run/declarations/artifact";
import { isDevBinding, readAll, type FullManifest } from "@just-run/declarations/manifest";
import { serviceEntries } from "@just-run/declarations/services";
import { checkName, isStringArray, object, type Context, type Json } from "@just-run/contracts";
import { resolvePackage } from "@just-run/sources/packages";
import { listEntries } from "@just-run/declarations/discovery";
import { terminalMode } from "@just-run/cli/output";
import type { SettingsSource } from "@just-run/declarations/settings";
import { checkLoads, compile } from "./compile.ts";
import {
  buildBindings, checkDevMounts, localCommands, writeComposition,
  type BindingChoices, type CompositionEntry, type EntryKind, type TreeEntry,
} from "./composition.ts";
import { actionMetadata } from "./declaration.ts";
import { descriptionBlock, documentedEntries } from "./descriptions.ts";
import { documentMapper, stageResources } from "./resources.ts";
import { readInvocation } from "./inputs.ts";

export { actionMetadata };
export type { ResourceMap } from "./resources.ts";

type Invocation = ({ file: string } | { definition: FullManifest }) & { args: string[] };
type Entry = CompositionEntry & { members: string[] };

function readDefinition(invocation: Invocation) {
  return "definition" in invocation ? invocation.definition : readAll(invocation.file);
}

export async function pack(input: Json, ctx: Context) {
  if (!object(input)) throw new Error(ctx.action + "：需要 invocation 槽位");
  for (const key of Object.keys(input)) {
    if (key !== "invocation" && key !== "project" && key !== "cli") throw new Error(ctx.action + "：不支持构建参数 " + key);
  }
  const { cli = {} } = input;
  if (!object(cli)) throw new Error(ctx.action + "：cli 需要命令名到制品文件名的映射");
  return build(await readInvocation(input, ctx), { cli });
}

export async function release(input: Json, ctx: Context) {
  if (!object(input)) throw new Error(ctx.action + "：需要 invocation 槽位");
  return publish(await readInvocation(input, ctx));
}

// 项目内的输出从项目根开始检查，避免中间的目录链接把写入重定向到项目外。
function checkOutputDirectory(base: string, dir: string) {
  return checkDirectory(dir, relativeWithin(base, dir) === undefined ? dir : base);
}

async function removeEmptyOutput(dir: string, created: string) {
  // 只回收本次 mkdir 新建的路径，保留已写入的制品或其他写入者留下的内容。
  for (let path = dir; ; path = dirname(path)) {
    const within = relativeWithin(created, path);
    if (within === undefined) return;
    try {
      await rmdir(path);
    } catch (error) {
      if (object(error) && (error.code === "ENOTEMPTY" || error.code === "EEXIST")) return;
      if (!object(error) || error.code !== "ENOENT") throw error;
    }
    if (!within) return;
  }
}

function filename(value: unknown): string {
  if (typeof value !== "string" || !value.endsWith(".mjs")) {
    throw new Error("制品需要不含目录的 .mjs 文件名");
  }
  return commandName(value);
}

// 从单文件构建其他项目时，只解开构建插件携带的运行时，不引用原项目。
async function runtimeModule(stage: string) {
  const target = join(stage, "runtime.js");
  const meta = import.meta;
  if ("jrRuntime" in meta && typeof meta.jrRuntime === "string") {
    await writeFile(target, inflateSync(Buffer.from(meta.jrRuntime, "base64")));
  } else {
    const file = fileURLToPath(import.meta.resolve("@just-run/build/standalone"));
    await compile(import.meta.dirname, file, target, file);
  }
  return target;
}

// 供独立命令和随版工具使用，生成与 runtimeModule 配套的初始化代码。
export async function builderRuntime(source: string, payload: string) {
  await compile(dirname(source), source, payload, source);
  const packed = deflateSync(await readFile(payload)).toString("base64");
  return "import.meta.jrRuntime=" + JSON.stringify(packed) + ";\n";
}

// 每个制品单独打包。用 Bun 报告核对实际导出与依赖，不执行作者模块。
async function bundle(base: string, item: Entry, target: string, main: string, requests: Iterable<string>) {
  const { source, members, tree } = item;
  const origin = tree ? source + " exports.cli." + tree.name : source;
  const out = await compile(base, main, target, origin, tree?.runtime ? "builder" : "mini");
  // 构建工具直接导入自己的运行时，另存一份供它在其他项目中构建独立命令。
  if (tree?.runtime) {
    const init = await builderRuntime(tree.runtime.module, target + ".runtime.js");
    await writeFile(target, init + await readFile(target, "utf8"));
  }
  for (const member of members) {
    if (!out.exports.includes(member)) throw new Error(source + "：缺少导出 " + member);
  }
  // Windows 跨盘时 Bun 可能报告 ../../C:/...，按报告内的入口目录排除临时文件。
  const stage = dirname(out.entryPoint);
  const authorFiles = (paths: string[]) => paths.filter(name => main === source || dirname(name) !== stage)
    .map(name => process.platform === "win32" ? name.replace(/^(?:\.\.\/)+(?=[A-Za-z]:\/)/, "") : name);
  // 无依赖的独立模块无需改写，保留源字节及其摘要。
  if (source.endsWith(".mjs") && out.standalone) await copyFile(source, target);
  // 临时入口与生成的运行时不属于作者输入。
  const modules = authorFiles(out.inputs);
  const inputs = [...modules];
  const local = (file: string) => relative(base, file).split(sep).join("/");
  if (main !== source) inputs.push(...new Set([local(source), ...[...requests].map(local)]));
  const record = { inputs, exports: out.exports };
  return { record, modules, omitted: authorFiles(out.omitted) };
}

export async function build(invocation: Invocation, { cli = {}, entries: selected, bindings = {}, packages = {} }: {
  cli?: Record<string, unknown>; entries?: { cli?: string[]; actions?: string[] };
  bindings?: BindingChoices; packages?: Record<string, "inline" | "external">;
} = {}) {
  const { args } = invocation;
  if (args.length > 1 || args[0] === "" || args[0]?.startsWith("-")) throw new Error("用法：build [输出目录]");
  const definition = await readDefinition(invocation);
  const { file, doc, limits, defaultCli } = definition;
  const deliveryPortable = readDeliveryPortable(doc.deliveryPortable, file);
  checkRuntime(doc.runtime, file);
  const base = dirname(file);
  const dir = args[0] ? resolve(args[0]) : join(base, "dist");
  await checkOutputDirectory(base, dir);
  function protect(input: string, output: string) {
    if (relativeWithin(output, input) !== undefined) {
      throw new Error(dir + "：输出目录包含源码 " + input + "，请使用独立输出目录");
    }
  }
  protect(base, dir);
  const entries = new Map<string, Entry>();
  const outputs = new Set(["build.json"]);
  function add(name: string, source: string, kind: EntryKind, member = "default", tree?: TreeEntry) {
    const entry = resolve(base, source);
    const composition = tree || /\.ya?ml$/i.test(entry) ? kind : undefined;
    if (!composition && !/\.[cm]?[jt]s$/.test(entry)) throw new Error(source + "：需要 JS、TS 模块或 YAML 组合入口");
    const prior = entries.get(name);
    if (prior?.tree && tree) {
      const first = prior.tree;
      // 树中的 call 只是短键，必须同时核对每个键在声明项目中的实际绑定。
      if (first.runtime?.module !== tree.runtime?.module || first.runtime?.start !== tree.runtime?.start
        || !isDeepStrictEqual(first.tree, tree.tree) || !isDeepStrictEqual(first.targets, tree.targets)) {
        throw new Error(name + "：制品路径冲突，" + first.name + " 与 " + tree.name + " 的命令树、绑定或运行时不一致");
      }
      first.launches ??= new Map([[first.name, first.runtime?.options]]);
      first.launches.set(tree.name, tree.runtime?.options);
      if (defaultCli && first.launches.has(defaultCli)) first.defaultCli = defaultCli;
      return prior;
    }
    if ((!prior && outputs.has(name.toLowerCase())) ||
        (prior && (tree || prior.tree || prior.source !== entry || prior.composition !== composition))) {
      throw new Error(name + "：制品路径冲突");
    }
    const item: Entry = prior ?? { source: entry, composition, tree, members: [], readOnly: false };
    if (kind === "actions") item.members.push(member);
    entries.set(name, item);
    outputs.add(name.toLowerCase());
    return item;
  }

  // 命令先占用公开文件名。动作按源模块复用制品，撞名时只调整动作文件和清单引用。
  const actionFiles = new Map<string, string>();
  const nextSuffix = new Map<string, number>();
  function actionFile(path: string) {
    const source = resolve(base, path);
    const existing = actionFiles.get(source);
    if (existing) return existing;
    const stem = basename(path, extname(path));
    let name = filename(stem + ".mjs");
    const key = name.toLowerCase();
    const prior = entries.get(name);
    if (outputs.has(key) && (prior?.source !== source || prior.composition)) {
      let suffix = nextSuffix.get(key) ?? 1;
      do {
        name = filename(stem + ".action" + (suffix === 1 ? "" : suffix) + ".mjs");
        suffix++;
      } while (outputs.has(name.toLowerCase()));
      nextSuffix.set(key, suffix);
    }
    actionFiles.set(source, name);
    return name;
  }

  // 同一份提供方清单可能挂载多次。本轮构建只读、校验一次，不按可能重名的包或命令合并。
  const declarations = new Map<SettingsSource, Record<string, Json>>();
  async function settingsFor(source?: SettingsSource) {
    if (!source) return;
    const prior = declarations.get(source);
    if (prior) return prior;
    const { readSettingsDeclaration } = await import("@just-run/declarations/settings");
    const declaration = readSettingsDeclaration(source);
    declarations.set(source, declaration);
    return declaration;
  }

  const settings = await settingsFor(definition.settings);
  // 用真实声明位置区分同名、同版甚至内容相同的提供方。只下发不透明摘要，
  // 归属不取决于命令名、挂载别名或独立制品的输出位置。
  const settingsProviders = new Map<string, string>();
  async function settingsProvider(source?: SettingsSource) {
    if (!source?.file) return;
    const prior = settingsProviders.get(source.file);
    if (prior) return prior;
    const { settingsProviderKey } = await import("@just-run/declarations/settings");
    const key = settingsProviderKey(await realpath(source.file));
    settingsProviders.set(source.file, key);
    return key;
  }
  // 发现层统一解释顶层签名、集合和跨项目挂载，不执行作者模块。
  const commands = new Map<string, TreeEntry>();
  const modules: Record<string, Json> = Object.create(null);
  const cliNames = selected && new Set(selected.cli);
  if (cliNames?.size !== 0 && Object.keys(definition.cli).length) {
    checkDevMounts(definition, bindings, cliNames);
    const discovered = selected
      ? (await Promise.all((selected.cli ?? []).map(name => listEntries(definition, undefined, name, "cli")))).flat()
      : await listEntries(definition, undefined, undefined, "cli");
    let local: ReturnType<typeof localCommands> | undefined;
    for (const item of discovered) {
      if (item.kind !== "cli") continue;
      if (item.tree) {
        const declaration = await settingsFor(item.settings);
        commands.set(item.name, {
          ...item, settings: declaration && { declaration, provider: await settingsProvider(item.settings) },
        });
        modules[item.name] = item.entry;
      } else if (Object.hasOwn(definition.cli, item.name)) {
        modules[item.name] = definition.cli[item.name];
      } else {
        // 只有脚本的原声明不能按公开名直取时，才为合并表或带空白的签名建索引。
        local ??= localCommands(definition, cliNames);
        modules[item.name] = local.get(item.name)?.value ?? item.entry;
      }
    }
  }
  const runtimes = doc.buildRuntime;
  if (defaultCli && (!cliNames || cliNames.has(defaultCli)) && !commands.has(defaultCli)) {
    throw new Error(file + " defaultCli：需要已导出的命令树 " + defaultCli);
  }
  if (runtimes !== undefined) {
    if (!object(runtimes)) throw new Error(file + "：buildRuntime 需要命令名到运行时的映射");
    for (const key of cliNames ?? Object.keys(runtimes)) {
      if (!Object.hasOwn(runtimes, key)) continue;
      const tree = commands.get(key);
      if (!tree) throw new Error(file + " buildRuntime." + key + "：需要已导出的命令树");
      tree.runtime = commandRuntime(file, key, runtimes[key]);
    }
  }
  // 只在有交付规则的组中选择入口。其余组可能是任意数据，不参与枚举和回执。
  const { cli: sourceCli, actions: sourceActions, services: sourceServices, triggers: sourceTriggers, ...groups }
    = object(doc.exports) ? doc.exports : {};
  const exported: Record<string, Record<string, unknown>> = {};
  const serviceSpecs = serviceEntries(doc, file);
  const selection = await buildBindings(definition, bindings);
  for (const kind of ["cli", "actions"] as const) {
    const available = kind === "cli" ? modules : definition.actions;
    const names = selected ? selected[kind] ?? [] : Object.keys(available);
    if (!names.length) continue;
    const items: Record<string, unknown> = Object.create(null);
    exported[kind] = items;
    for (const key of names) {
      const at = file + " exports." + kind + "." + key;
      if (!Object.hasOwn(available, key)) throw new Error(at + "：入口不存在");
      checkName(key, at);
      const tree = kind === "cli" ? commands.get(key) : undefined;
      if (kind === "cli") commandName(key);
      else await selection.checkExport(key);
      const output = kind === "cli"
        ? filename(Object.hasOwn(cli, key) ? cli[key] : tree?.runtime?.file ?? key + ".mjs")
        : undefined;
      if (tree && output) {
        add(output, file, "cli", undefined, tree);
        // 命令树和解析选项已编入模块，保留根入口的其余声明。
        const { commands, call, options, exclusive, output: mode, argv, stopAtPositional, ...info } = tree.tree;
        // 只补交付摘要，不把默认签名的说明再写回帮助树。
        if (commands && call === undefined && (info.description === undefined || info.capabilities === undefined)) {
          const { action } = layers(tree.tree);
          if (info.description === undefined && action?.description) info.description = action.description;
          if (info.capabilities === undefined && action?.capabilities !== undefined) info.capabilities = action.capabilities;
        }
        entryInfo(info, at);
        items[key] = { ...info, module: output };
        continue;
      }
      const value = available[key];
      const spec = object(value) ? value.module : value;
      if (typeof spec !== "string" || !spec) throw new Error(at + "：需要模块路径");
      if (kind === "actions" && object(value)) {
        if ("native" in value) throw new Error(at + "：发行入口不能指定 native");
        entryInfo(value, at);
      }
      const { path, member } = moduleParts(spec, at);
      if (kind === "cli" && member) throw new Error(at + "：无效的模块导出");
      const name = output ?? actionFile(path);
      const entry = add(name, path, kind, member);
      if (kind === "actions") (entry.actionNames ??= []).push(key);
      const module = name + (member ? "#" + member : "");
      if (kind === "cli" && object(value) && terminalMode(value.output, path, at)) {
        entry.terminal = true;
        // 输出方式已经编入命令；发行入口是可直接执行的模块。
        const { output, ...info } = value;
        items[key] = { ...info, module };
      } else if (kind === "actions" && object(value)) {
        const { readOnly, fields } = await actionMetadata(base, value, at, limits);
        if (readOnly) entry.readOnly = true;
        items[key] = { ...fields, module };
      } else {
        items[key] = object(value) ? { ...value, module } : module;
      }
    }
  }
  if (!entries.size) throw new Error(file + "：无可构建的入口");
  // 运行时仍需要完整声明；只有交付描述按本次选中的入口裁剪。
  const published = {
    name: definition.name, version: definition.version, doc,
    actions: exported.actions ?? {},
    defaultAction: definition.defaultAction && exported.actions && Object.hasOwn(exported.actions, definition.defaultAction)
      ? definition.defaultAction : undefined,
    defaultCli: defaultCli && commands.has(defaultCli) ? defaultCli : undefined,
  };
  // 部分制品只继承闭合的服务和该组服务用到的规则。全量构建保留独立公开的规则。
  const services = new Set<string>();
  const rules = new Set<string>();
  if (selected && exported.actions) for (const [name, service] of serviceSpecs) {
    if (!service.actions.every(action => Object.hasOwn(exported.actions, action))) continue;
    services.add(name);
    for (const rule of service.triggers) rules.add(rule);
  }
  for (const kind of ["services", "triggers"] as const) {
    const group = kind === "services" ? sourceServices : sourceTriggers;
    if (group === undefined) continue;
    if (!object(group)) throw new Error(file + " exports." + kind + " 需要具名对象");
    const names = kind === "services" ? services : rules;
    if (!selected) exported[kind] = group;
    else if (names.size) exported[kind] = Object.fromEntries([...names].map(name => [name, group[name]]));
  }
  // 先核对所有入口和记录的目标，避免写完资源才发现入口被目录或链接占用。
  const topLevel = [...entries.keys(), "build.json"];
  for (const name of topLevel) await regularFile(join(dir, name));
  const inline = new Map<string, string>();
  for (const [name, mode] of Object.entries(packages)) {
    if (mode !== "inline") throw new Error(file + "：独立制品不能外置依赖 " + name);
    inline.set(name, (await resolvePackage(file, name)).root);
  }
  const created = await mkdir(dir, { recursive: true });
  try {
    const outputRoot = await realpath(dir);
    const sourceRoot = await realpath(base);
    protect(sourceRoot, outputRoot);
    await using temporary = await mkdtempDisposable(join(outputRoot, ".build-"));
    const stage = temporary.path;
    const records = new Map<string, Awaited<ReturnType<typeof bundle>>["record"]>();
    const descriptions = new Map<string, Map<string, BindingSource>>();
    const embedded = new Set<string>();
    const omittedBindings = new Set<string>();
    const inlinePackages = new Set<string>();
    const moduleSources = new Map<string, string>();
    const providers = new Map([[file, definition]]);
    const sources = new Set<string>();
    const fixedInputs = new Set<string>();
    let runtime;
    for (const [name, entry] of entries) {
      const target = join(stage, name);
      let main = entry.source;
      let requests: Iterable<string> = [];
      if (entry.composition) {
        const module = entry.tree?.runtime?.module ?? (runtime ??= await runtimeModule(stage));
        main = target + ".js";
        const result = await writeComposition({ entry, main, runtimeModule: module, embedded,
          definition, published, selection, providers });
        requests = result.requests;
        for (const alias of result.omitted) omittedBindings.add(alias);
        if (entry.tree) descriptions.set(name, result.bindings);
      }
      const result = await bundle(base, entry, target, main, requests);
      records.set(name, result.record);
      if (inline.size || selection.omittedSources.size) {
        for (const path of result.modules) moduleSources.set(resolve(base, path), name);
      }
      // 裁掉的实现仍是源码，不能被同名制品覆盖。自定义运行时只接管动态加载检查。
      for (const path of result.omitted) sources.add(resolve(base, path));
      for (const input of result.record.inputs) {
        const path = resolve(base, input);
        sources.add(path);
        if (!entry.tree?.runtime) fixedInputs.add(path);
      }
    }
    // 请求的别名必须由选中的入口实际引用；不把已安装当成已交付。
    for (const [alias, choice] of Object.entries(bindings)) {
      if (choice === "include" && !embedded.has(alias)) throw new Error(file + " plugins." + alias + "：所选入口未引用该绑定，不能 include");
    }
    const omitRoots = new Map<string, string>();
    for (const [alias, manifest] of selection.omittedSources) {
      if (!manifest) continue;
      const at = selection.requiredSources.get(manifest);
      if (at) throw new Error(at + "：必需路径与省略的可选绑定 " + alias + " 共享来源，不能省略");
      omitRoots.set(alias, dirname(manifest));
    }
    function inPackage(root: string, path: string) {
      const name = relativeWithin(root, path);
      // 嵌套安装的另一包不是当前包的模块。
      return name !== undefined && !name.split(sep).includes("node_modules");
    }
    // 用相同的真实路径核对输入和输出，避免目录别名绕过源码及资源保护。
    const roots = new Set<string>();
    // 纯分组可能只挂载其他项目的命令，没有自己的调用绑定。
    const docs = documentedEntries(file, exported, commands);
    for (const manifest of docs.keys()) if (!providers.has(manifest)) providers.set(manifest, await readAll(manifest));
    const owners = new Map<string, { definition: FullManifest; aliases: string[] }>();
    for (const provider of providers.values()) {
      const root = await realpath(dirname(provider.file));
      protect(root, outputRoot);
      roots.add(root);
      const file = join(root, basename(provider.file));
      const owner = owners.get(file);
      if (owner) owner.aliases.push(provider.file);
      else owners.set(file, { definition: { ...provider, file }, aliases: [provider.file] });
    }
    for (const source of sources) {
      protect(source, dir);
      const path = await realpath(source);
      protect(path, outputRoot);
      const module = moduleSources.get(source);
      if (module) {
        for (const [alias, root] of omitRoots) if (inPackage(root, path)) {
          throw new Error(file + " " + module + "：必需模块 " + relative(base, source) + " 与省略的可选绑定 " + alias + " 共享来源，不能省略");
        }
        for (const [name, root] of inline) if (inPackage(root, path)) inlinePackages.add(name);
      }
      if (fixedInputs.has(source)) await checkLoads(path, !roots.has(dirname(path)));
    }
    for (const name of inline.keys()) if (!inlinePackages.has(name)) {
      throw new Error(file + " packages." + name + "：所选入口未将该包的模块编入制品，不能 inline");
    }
    // 源码检查通过后才运行资源准备动作，每个实际提供方只准备一次。
    let resources: Record<string, { sha256: string }> | undefined;
    let documentation: DeliveryDocumentation = { status: "unavailable" };
    for (const { definition: owner, aliases } of owners.values()) {
      const extra = owner.doc.resources === undefined ? undefined
        : await stageResources(owner, outputRoot, stage, [...topLevel, ...Object.keys(resources ?? {})]);
      if (extra) resources = { ...resources, ...extra.report };
      const mapper = documentMapper(owner, extra?.sources);
      for (const manifest of aliases) {
        if (manifest === file) documentation = mapper.plugin();
        for (const { spec, at } of docs.get(manifest) ?? []) mapper.entry(spec, at);
      }
    }
    // 资源准备完成后写入随包路径，再对最终字节做一次摘要；发布和安装沿用同一份校验。
    const files: Record<string, unknown> = Object.create(null);
    const paths = Object.keys(resources ?? {});
    for (const [name, record] of records) {
      const target = join(stage, name);
      const tree = entries.get(name)?.tree;
      const bindings = descriptions.get(name);
      if (tree && bindings) await appendFile(target, descriptionBlock(published, tree, commands, paths, bindings, documentation));
      files[name] = { ...record, sha256: await fileSha256(target) };
    }
    const unusedOptionalBindings = Object.entries(definition.refs).filter(([key, ref]) =>
      isPackageRef(ref) && ref.optional && !embedded.has(key) && !omittedBindings.has(key)).map(([alias]) => alias);
    const bindingResults = Object.fromEntries([...Array.from(embedded, alias => [alias, "include"]),
      ...Array.from(omittedBindings, alias => [alias, "omit"])]);
    const packageResults = Object.fromEntries(Array.from(inlinePackages, name => [name, "inline"]));
    const report = { manifest: digest(doc), settings, docs: doc.docs, documentation, exports: { ...groups, ...exported }, files, resources, embedded: [...embedded],
      deliveryPortable,
      ...(omittedBindings.size ? { omittedBindings: [...omittedBindings] } : {}),
      ...(unusedOptionalBindings.length ? { unusedOptionalBindings } : {}),
      ...(inlinePackages.size ? { packages: packageResults } : {}), ...(selected ? { selectedEntries: true } : {}) };
    await writeFile(join(stage, "build.json"), JSON.stringify(report, null, 2) + "\n");
    for (const name of Object.keys(resources ?? {})) {
      const output = join(outputRoot, name);
      await mkdir(dirname(output), { recursive: true });
      await rename(join(stage, "resources", name), output);
    }
    for (const name of topLevel) await rename(join(stage, name), join(outputRoot, name));
    const delivered = Object.fromEntries(Object.entries(exported).map(([kind, group]) => [kind, Object.keys(group)]));
    return { directory: dir, files: [...entries.keys()], entries: delivered, resources: paths, embedded: [...embedded],
      bindings: bindingResults, packages: packageResults };
  } catch (cause) {
    if (created) {
      try {
        await removeEmptyOutput(dir, created);
      } catch (cleanup) {
        throw new AggregateError([cause, cleanup], dir + "：构建失败且无法清理新建输出目录");
      }
    }
    throw cause;
  }
}

export async function publish(invocation: Invocation) {
  const { args } = invocation;
  if (args.length > 2 || args.some(arg => !arg || arg.startsWith("-"))) {
    throw new Error("用法：publish [制品目录] [发行目录]");
  }
  return publishArtifacts(await readDefinition(invocation), { dir: args[0], feed: args[1] });
}

// 命令和动作只解析各自的输入；输出位置和发行规则由制品发布方统一决定。
export async function publishArtifacts(definition: FullManifest, paths: { dir?: string; feed?: string }) {
  const { file, doc, plugins, refs: authorRefs } = definition;
  const base = dirname(file);
  const dir = paths.dir === undefined ? join(base, "dist") : resolve(paths.dir);
  const feed = paths.feed === undefined ? join(base, "feed") : resolve(paths.feed);
  await checkOutputDirectory(base, dir);
  const record = join(dir, "build.json");
  if (!await regularFile(record)) throw new Error(record + "：缺少构建记录，请重新构建");
  const report = await readJson(record);
  if (!object(report) || report.manifest !== digest(doc) || !object(report.exports)
    || report.deliveryPortable !== doc.deliveryPortable
    || (doc.settings === undefined) !== (report.settings === undefined)
    || !object(report.files) || !Object.keys(report.files).length
    || ((doc.resources !== undefined || report.resources !== undefined) && !object(report.resources))) {
    throw new Error(dir + "：构建记录不匹配，请重新构建");
  }
  // 只有要写入清单的声明需要在处理前排除非有限数和过深结构，制品溯源图不计入清单。
  try {
    documentValue({ exports: report.exports, settings: report.settings ?? null });
  } catch (cause) {
    throw new Error(record + "：" + (cause instanceof Error ? cause.message : "交付声明无效"), { cause });
  }
  const modules = Object.entries(report.files);
  for (const [key] of modules) filename(key);
  const files = [...modules, ...Object.entries(report.resources ?? {})];
  checkArtifactPaths(["build.json", ...files.map(([key]) => key)]);
  const { name, version, description, runtime, defaultAction, defaultService } = doc;
  checkRuntime(runtime, file);
  if (typeof name !== "string" || !name.trim() || typeof description !== "string" || !description.trim()
    || !exactVersion(version)) {
    throw new Error(file + "：发布需要 name、精确 version 和 description");
  }
  const documentation = readDeliveryDocumentation(report.documentation, Object.keys(report.resources ?? {}), record);
  const settings = report.settings === undefined ? undefined
    : (await import("@just-run/declarations/settings")).readSettingsDeclaration({ version, value: report.settings });
  const manifest = join(feed, "jr.yaml");
  // 固定组合已包含这些函数，安装时不再要求使用方取得作者的源码或本机源。
  const { embedded } = report;
  if (!isStringArray(embedded)) throw new Error(dir + " build.json：embedded 需要内联依赖名数组，请重新构建");
  const exclude = new Set(embedded);
  for (const key of ["omittedBindings", "unusedOptionalBindings"]) {
    const aliases = report[key] ?? [];
    if (!isStringArray(aliases)) throw new Error(dir + " build.json：" + key + " 无效，请重新构建");
    for (const alias of aliases) {
      const ref = authorRefs[alias];
      if (!ref || !isPackageRef(ref) || !ref.optional || exclude.has(alias)) {
        throw new Error(dir + " build.json：" + key + " 无效：" + alias + "，请重新构建");
      }
      exclude.add(alias);
    }
  }
  if (report.selectedEntries !== undefined && report.selectedEntries !== true) throw new Error(dir + " build.json：selectedEntries 无效，请重新构建");
  const imports = Object.entries(plugins).filter(([key, spec]) => !exclude.has(key) && !isDevBinding(spec));
  const refs = Object.entries(dependencies({ plugins: Object.fromEntries(imports) }, file));
  const publishedDefaultAction = report.selectedEntries && typeof defaultAction === "string"
    && (!object(report.exports.actions) || !Object.hasOwn(report.exports.actions, defaultAction)) ? undefined : defaultAction;
  const publishedDefaultService = report.selectedEntries && typeof defaultService === "string"
    && (!object(report.exports.services) || !Object.hasOwn(report.exports.services, defaultService)) ? undefined : defaultService;
  serviceEntries({ exports: report.exports, ...(publishedDefaultService === undefined ? {} : { defaultService: publishedDefaultService }) }, record);
  function relativePlugins(base: string) {
    if (!refs.length) return;
    return Object.fromEntries(refs.map(([alias, ref]) => {
      const source = address(file, ref);
      const path = source.startsWith("https:") ? source : relative(base, source);
      if (isAbsolute(path)) throw new Error(file + " plugins." + alias + "：无法生成相对发行地址");
      const module = path.split(sep).join("/");
      const spec = plugins[alias];
      if (!object(spec)) return [alias, module];
      const { dev, ...binding } = spec;
      binding.module = module;
      return [alias, binding];
    }));
  }
  const dest = join(feed, version);
  const versions: Record<string, string> = Object.create(null);
  await checkOutputDirectory(base, feed);
  await mkdir(feed, { recursive: true });
  if (await regularFile(manifest)) {
    const current = await readManifest(manifest);
    if (!object(current) || current.name !== name || !object(current.artifacts)) {
      throw new Error(manifest + "：拒绝覆盖其他项目或作者清单");
    }
    if (current.versions !== undefined) {
      if (!object(current.versions)) throw new Error(manifest + "：versions 需要版本到清单的映射");
      for (const [key, path] of Object.entries(current.versions)) {
        if (!exactVersion(key) || typeof path !== "string" || !path.trim() || isAbsolute(path) || path.includes(":")) {
          throw new Error(manifest + " versions." + key + "：需要精确版本和相对清单路径");
        }
        versions[key] = path;
      }
    }
  }
  if (version in versions || lstatSync(dest, { throwIfNoEntry: false })) throw new Error(dest + "：版本已存在，请更换版本");
  const stage = await mkdtemp(join(feed, ".publish-"));
  try {
    const next = join(stage, version);
    await mkdir(next);
    const artifacts: Record<string, { url: string; sha256: string }> = Object.create(null);
    const local: typeof artifacts = Object.create(null);
    for (const [key, info] of files) {
      const source = join(dir, key);
      await checkDirectory(dirname(source), dir);
      if (!await regularFile(source)) throw new Error(key + "：缺少制品，请重新构建");
      const target = join(next, key);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
      const sha256 = await fileSha256(target);
      if (!object(info) || info.sha256 !== sha256) throw new Error(key + "：制品摘要不符，请重新构建");
      artifacts[key] = { url: "./" + version + "/" + key, sha256 };
      local[key] = { url: "./" + key, sha256 };
    }
    // 版本清单和制品一起提交。两份清单各以其最终目录为相对地址的基准。
    // 根声明取自已核对摘要的清单；资源随 artifacts 交付，versions 只由索引生成。
    const { commands, buildRuntime, buildWorkers, deployment, defaultCli, resources, versions: index, ...declaration } = doc;
    const release = { ...declaration, defaultAction: publishedDefaultAction, defaultService: publishedDefaultService,
      settings, documentation, exports: report.exports };
    const versionManifest = join(next, "jr.yaml");
    await writeFile(versionManifest, stringify({
      ...release, plugins: relativePlugins(dest), artifacts: { default: local },
    }));
    // 相对路径也计入展开预算。按最终位置展开版本清单，依赖树只从索引解析一次。
    const { pin } = releaseMetadata(await document(versionManifest), join(dest, "jr.yaml"));
    // 这里的动作来自已展开的 JSON，制品映射已经核对。外置契约只读已验摘要的暂存文件。
    const actions = (pin.exports.actions ?? {}) as Record<string, Json>;
    const staged = { file: versionManifest, name: pin.name, version: pin.version, limits: pin.limits, actions, plugins: {} };
    for (const key of Object.keys(actions)) {
      const { at, options } = parseAction(staged, key, "exports.actions");
      checkSchemas(options, at);
    }
    versions[version] = "./" + version + "/jr.yaml";
    const pending = join(stage, "jr.yaml");
    await writeFile(pending, stringify({
      ...release, plugins: relativePlugins(feed), artifacts: { default: artifacts }, versions,
    }));
    await resolveRelease(await document(pending), manifest);
    await rename(next, dest);
    try {
      await rename(pending, manifest);
    } catch (cause) {
      // 清单未切换，撤回本次版本，允许修复后原版重试。
      try {
        await rename(dest, next);
      } catch (rollback) {
        throw new AggregateError([cause, rollback], manifest + "：更新失败且无法撤回 " + dest);
      }
      throw cause;
    }
    return { name, version, manifest };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
