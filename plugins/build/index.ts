import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { lstatSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { deflateSync, inflateSync } from "node:zlib";
import { stringify } from "yaml";
import { checkSchemas, digest } from "../../src/bindings.ts";
import { bindingOptions, checkName, entryInfo, moduleParts, readDocument, readManifest } from "../../src/config.ts";
import { address, checkRuntime, commandName, dependencies, document, exactVersion, resolveRelease } from "../../src/install-release.ts";
import { readProjectDefinition } from "../../src/manifest.ts";
import { isStringArray, object, type Context, type Json } from "../../src/model.ts";
import { listProject } from "../../src/project.ts";
import { terminalMode } from "../../src/terminal.ts";
import { compositionBindings, compositionBuilder, type EntryKind, type TreeEntry } from "./composition.ts";
import { declarationOptions } from "./declaration.ts";

type Project = { file: string; args: string[] };
type Entry = {
  source: string; composition?: EntryKind; tree?: TreeEntry;
  members: string[]; readOnly: boolean; terminal?: boolean; buildRuntime?: string;
};

async function invocation(input: Json, ctx: Context): Promise<Project> {
  if (!object(input)) throw new Error(ctx.action + "：需要 project 槽位");
  const project = await ctx.get(input.project);
  if (!object(project) || typeof project.file !== "string" || !isStringArray(project.args)) {
    throw new Error(ctx.action + "：需要项目路径与参数数组");
  }
  return { file: project.file, args: project.args };
}

export async function pack(input: Json, ctx: Context) {
  return build(await invocation(input, ctx), input);
}

export async function release(input: Json, ctx: Context) {
  return publish(await invocation(input, ctx));
}

function filename(value: unknown): string {
  if (typeof value !== "string" || !value.endsWith(".mjs")) {
    throw new Error("制品需要不含目录的 .mjs 文件名");
  }
  return commandName(value);
}

async function compile(base: string, main: string, target: string, source: string) {
  try {
    await promisify(execFile)("bun", [
      "--no-env-file", "build", main, "--target=node", "--format=esm", "--minify",
      "--outfile=" + target, "--metafile=" + target + ".json",
    ], { cwd: base, windowsHide: true });
  } catch (error) {
    const reason = object(error) && error.code === "ENOENT" ? "找不到 Bun" : "请检查入口、语法与依赖";
    throw new Error(source + "：Bun 构建失败，" + reason, { cause: error });
  }
}

// 从单文件构建其他项目时，只解开构建插件携带的运行时，不引用原项目。
async function runtimeModule(stage: string) {
  const target = join(stage, "runtime.js");
  const meta = import.meta;
  if ("jrRuntime" in meta && typeof meta.jrRuntime === "string") {
    await writeFile(target, inflateSync(Buffer.from(meta.jrRuntime, "base64")));
  } else {
    const file = join(import.meta.dirname, "standalone.ts");
    await compile(import.meta.dirname, file, target, file);
  }
  return target;
}

async function compileEntry(base: string, source: string, target: string, main: string) {
  await compile(base, main, target, source);
  const report = await readDocument(target + ".json");
  if (!object(report) || !object(report.outputs) || !object(report.inputs)) throw new Error(source + "：无效的 Bun 报告");
  const outputs = Object.values(report.outputs);
  const out = outputs[0];
  if (outputs.length !== 1 || !object(out) || !object(out.inputs) || !isStringArray(out.exports)
    || typeof out.entryPoint !== "string") throw new Error(source + "：需要单文件 ESM 制品");
  // Windows 跨盘时 Bun 可能报告 ../../C:/...，按报告内的入口目录排除临时文件。
  const stage = dirname(out.entryPoint);
  const inputs = Object.keys(out.inputs).filter(name => main === source || dirname(name) !== stage);
  return { inputs, exports: out.exports, entry: report.inputs[out.entryPoint] };
}

// 每个入口单独打包。用 Bun 报告核对实际导出与依赖，不执行作者模块。
async function bundle(base: string, { source, members, buildRuntime }: Entry, target: string, main: string, requests: Set<string>) {
  const out = await compileEntry(base, source, target, main);
  // 构建工具直接导入自己的运行时，另存一份供它在其他项目中构建独立命令。
  if (buildRuntime) {
    const payload = target + ".runtime.js";
    await compile(dirname(buildRuntime), buildRuntime, payload, buildRuntime);
    const packed = deflateSync(await readFile(payload)).toString("base64");
    const code = await readFile(target, "utf8");
    await writeFile(target, "import.meta.jrRuntime=" + JSON.stringify(packed) + ";\n" + code);
  }
  for (const member of members) {
    if (!out.exports.includes(member)) throw new Error(source + "：缺少导出 " + member);
  }
  const { entry, inputs } = out;
  // 无依赖的独立模块无需改写，保留源字节及其摘要。
  if (source.endsWith(".mjs") && object(entry) && Array.isArray(entry.imports) && !entry.imports.length) {
    await copyFile(source, target);
  }
  // 临时入口与生成的运行时不属于作者输入。
  const local = (file: string) => relative(base, file).split(sep).join("/");
  if (main !== source) inputs.push(...new Set([local(source), ...[...requests].map(local)]));
  return { inputs, exports: out.exports, sha256: hash("sha256", await readFile(target)) };
}

export async function build({ file: path, args }: Project, options: Json = {}) {
  if (args.length > 1 || args[0] === "" || args[0]?.startsWith("-")) throw new Error("用法：build [输出目录]");
  const definition = await readProjectDefinition(path);
  const { file, doc, limits } = definition;
  if (!doc.exports || !object(options)) throw new Error(file + "：构建需要 exports");
  checkRuntime(doc.runtime, file);
  const base = dirname(file);
  const dir = args[0] ? resolve(args[0]) : join(base, "dist");
  const { cli = {}, extra = {} } = options;
  if (!object(cli) || !object(extra)) throw new Error("构建请求的 cli 和 extra 需要对象");
  const entries = new Map<string, Entry>();
  const outputs = new Set(["build.json"]);
  function add(name: string, source: string, kind?: EntryKind, member = "default", tree?: TreeEntry) {
    const entry = resolve(base, source);
    const composition = tree || /\.ya?ml$/i.test(entry) ? kind : undefined;
    if (!composition && !/\.[cm]?[jt]s$/.test(entry)) throw new Error(source + "：需要 JS、TS 模块或 YAML 组合入口");
    const prior = entries.get(name);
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
  const extraNames = new Set(Object.keys(extra).map(name => name.toLowerCase()));
  function actionFile(path: string) {
    const source = resolve(base, path);
    const existing = actionFiles.get(source);
    if (existing) return existing;
    const stem = basename(path, extname(path));
    let name = filename(stem + ".mjs");
    const prior = entries.get(name);
    if (outputs.has(name.toLowerCase()) && (prior?.source !== source || prior.composition)) {
      let suffix = 1;
      do {
        name = filename(stem + ".action" + (suffix === 1 ? "" : suffix) + ".mjs");
        suffix++;
      } while (outputs.has(name.toLowerCase()) || extraNames.has(name.toLowerCase()));
    }
    actionFiles.set(source, name);
    return name;
  }

  // 发现层统一解释顶层签名、集合和跨项目挂载，不执行作者模块。
  const commands = new Map<string, TreeEntry>();
  const modules: Record<string, unknown> = Object.create(null);
  if (Object.keys(definition.cli).length) {
    for (const item of await listProject(definition)) {
      if (item.kind !== "cli") continue;
      if (item.tree) commands.set(item.name, item);
      modules[item.name] = definition.cli[item.name] ?? item.entry;
    }
  }
  const exported: Record<string, Record<string, unknown>> = {};
  for (const kind of ["cli", "actions"] as const) {
    const group = kind === "cli" ? modules : definition.actions;
    if (!Object.keys(group).length) continue;
    const items: Record<string, unknown> = Object.create(null);
    exported[kind] = items;
    for (const [key, value] of Object.entries(group)) {
      const spec = object(value) ? value.module : value;
      const at = file + " exports." + kind + "." + key;
      checkName(key, at);
      const tree = kind === "cli" ? commands.get(key) : undefined;
      if (kind === "cli") commandName(key);
      const output = kind === "cli" ? filename(Object.hasOwn(cli, key) ? cli[key] : key + ".mjs") : undefined;
      if (tree && output) {
        add(output, file, "cli", undefined, tree);
        items[key] = { ...entryInfo(tree.tree, doc, at), module: output };
        continue;
      }
      if (typeof spec !== "string" || !spec) throw new Error(at + "：需要模块路径");
      if (object(value)) {
        if ("native" in value) throw new Error(at + "：发行入口不能指定 native");
        entryInfo(value, doc, at);
      }
      const { path, member } = moduleParts(spec, at);
      if (kind === "cli" && member) throw new Error(at + "：无效的模块导出");
      const name = output ?? actionFile(path);
      const entry = add(name, path, kind, member);
      const module = name + (member ? "#" + member : "");
      if (kind === "cli" && object(value) && terminalMode(value.output, path, at)) {
        entry.terminal = true;
        // 输出方式已经编入命令；发行入口是可直接执行的模块。
        const { output, ...info } = value;
        items[key] = { ...info, module };
      } else if (kind === "actions" && object(value)) {
        const options = "declaration" in value ? declarationOptions(base, value, at) : value;
        // 按作者清单读取输入、结果和回调的 Schema，制品不再依赖作者目录。
        const binding = await bindingOptions(options, base, at, limits);
        checkSchemas(binding, at);
        const { schema, resultSchema, callbacks } = binding;
        if (binding.readOnly) entry.readOnly = true;
        items[key] = { ...options, module, schema, resultSchema, callbacks };
      } else {
        items[key] = object(value) ? { ...value, module } : module;
      }
    }
  }
  for (const [name, entry] of Object.entries(extra)) {
    if (typeof entry !== "string") throw new Error(name + "：需要额外入口路径");
    add(filename(name), entry);
  }
  if (!entries.size) throw new Error(file + "：无可构建的入口");
  if (doc.buildRuntime !== undefined) {
    if (!object(doc.buildRuntime)) throw new Error(file + "：buildRuntime 需要命令名到运行时模块的映射");
    for (const [key, path] of Object.entries(doc.buildRuntime)) {
      const target = [...entries.values()].find(entry => entry.tree?.name === key);
      if (!target || typeof path !== "string" || !/\.[cm]?[jt]s$/.test(path)) {
        throw new Error(file + " buildRuntime." + key + "：需要已导出的命令树和本地 JS/TS 运行时入口");
      }
      target.buildRuntime = resolve(base, path);
    }
  }
  await mkdir(dir, { recursive: true });
  const stage = await mkdtemp(join(dir, ".build-"));
  try {
    const files: Record<string, Awaited<ReturnType<typeof bundle>>> = {};
    const embedded = new Set<string>();
    let locals, runtime;
    for (const [name, entry] of entries) {
      const target = join(stage, name);
      let main = entry.source;
      const builder = compositionBuilder(embedded, entry.buildRuntime);
      if (entry.composition) {
        locals ??= await compositionBindings(definition);
        if (!entry.buildRuntime) runtime ??= await runtimeModule(stage);
        main = target + ".js";
        await builder.writeEntry(locals, main, entry);
      }
      const info = await bundle(base, entry, target, main, builder.requests);
      // 一个入口的输出也不能覆盖另一个入口或其依赖。
      for (const input of [entry.source, ...info.inputs]) {
        if (outputs.has(relative(dir, resolve(base, input)).toLowerCase())) {
          throw new Error(input + "：制品路径冲突，请更换输出目录");
        }
      }
      files[name] = info;
    }
    const report = { manifest: digest(doc), exports: exported, files, embedded: [...embedded] };
    await writeFile(join(stage, "build.json"), JSON.stringify(report, null, 2) + "\n");
    for (const name of [...entries.keys(), "build.json"]) await rename(join(stage, name), join(dir, name));
    return { directory: dir, files: [...entries.keys()] };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function publish({ file, args }: Project) {
  if (args.length > 2 || args.some(arg => !arg || arg.startsWith("-"))) {
    throw new Error("用法：publish [制品目录] [发行目录]");
  }
  const dir = args[0] ? resolve(args[0]) : join(dirname(file), "dist");
  const feed = args[1] ? resolve(args[1]) : join(dirname(file), "feed");
  const doc = await readManifest(file);
  const report = await readDocument(join(dir, "build.json"));
  if (!object(doc) || !object(report) || report.manifest !== digest(doc) || !object(report.exports)
    || !object(report.files) || !Object.keys(report.files).length) throw new Error(dir + "：构建记录不匹配，请重新构建");
  const { name, version, description, example, runtime, limits } = doc;
  checkRuntime(runtime, file);
  if (typeof name !== "string" || !name.trim() || typeof description !== "string" || !description.trim()
    || !exactVersion(version)) {
    throw new Error(file + "：发布需要 name、精确 version 和 description");
  }
  const manifest = join(feed, "jr.yaml");
  // 固定组合已包含这些函数，安装时不再要求使用方取得作者的源码或本机源。
  const embedded = report.embedded ?? [];
  if (!isStringArray(embedded)) throw new Error(dir + "：内联依赖记录无效，请重新构建");
  const imports = object(doc.plugins) ? Object.entries(doc.plugins).filter(([key]) => !embedded.includes(key)) : [];
  const refs = dependencies(embedded.length ? { plugins: Object.fromEntries(imports) } : doc, file);
  function relativePlugins(base: string) {
    if (!Object.keys(refs).length) return;
    return Object.fromEntries(Object.entries(refs).map(([alias, ref]) => {
      const source = address(file, ref);
      if (source.startsWith("https:")) return [alias, source];
      const path = relative(base, source);
      if (isAbsolute(path)) throw new Error(file + " plugins." + alias + "：无法生成相对发行地址");
      return [alias, path.split(sep).join("/")];
    }));
  }
  const dest = join(feed, version);
  const versions: Record<string, string> = Object.create(null);
  await mkdir(feed, { recursive: true });
  if (lstatSync(manifest, { throwIfNoEntry: false })) {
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
    const artifacts: Record<string, { url: string; sha256: string }> = {};
    const local: typeof artifacts = {};
    for (const [key, info] of Object.entries(report.files)) {
      const target = join(next, filename(key));
      await copyFile(join(dir, key), target);
      const sha256 = hash("sha256", await readFile(target));
      if (!object(info) || info.sha256 !== sha256) throw new Error(key + "：制品摘要不符，请重新构建");
      artifacts[key] = { url: "./" + version + "/" + key, sha256 };
      local[key] = { url: "./" + key, sha256 };
    }
    // 版本清单和制品一起提交。两份清单各以其最终目录为相对地址的基准。
    const release = { name, version, description, example, runtime, limits, exports: report.exports };
    await writeFile(join(next, "jr.yaml"), stringify({
      ...release, plugins: relativePlugins(dest), artifacts: { default: local },
    }));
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
