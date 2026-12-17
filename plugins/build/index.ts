import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { lstatSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { stringify } from "yaml";
import { checkSchemas, digest } from "../../src/bindings.ts";
import { bindingOptions, checkName, entryInfo, moduleParts, readDocument } from "../../src/config.ts";
import { address, checkRuntime, commandName, dependencies, document, exactVersion, resolveRelease } from "../../src/install-release.ts";
import { isStringArray, object, type Context, type Json } from "../../src/model.ts";
import { readQuotas } from "../../src/request.ts";
import { terminalMode } from "../../src/terminal.ts";
import { compositionBindings, compositionEntry, type EntryKind } from "./composition.ts";
import { declarationOptions } from "./declaration.ts";

type Project = { file: string; args: string[] };
type Entry = { source: string; composition?: EntryKind; members: string[]; readOnly: boolean; terminal?: boolean };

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

// 每个入口单独打包。用 Bun 报告核对实际导出与依赖，不执行作者模块。
async function bundle(base: string, { source, members }: Entry, target: string, main: string) {
  const meta = target + ".json";
  try {
    await promisify(execFile)("bun", [
      "--no-env-file", "build", main, "--target=node", "--format=esm", "--minify",
      "--outfile=" + target, "--metafile=" + meta,
    ], { cwd: base, windowsHide: true });
  } catch (error) {
    const reason = object(error) && error.code === "ENOENT" ? "找不到 Bun" : "请检查入口、语法与依赖";
    throw new Error(source + "：Bun 构建失败，" + reason, { cause: error });
  }
  const report = await readDocument(meta);
  if (!object(report) || !object(report.outputs) || !object(report.inputs)) throw new Error(source + "：无效的 Bun 报告");
  const outputs = Object.values(report.outputs);
  const out = outputs[0];
  if (outputs.length !== 1 || !object(out) || !object(out.inputs) || !isStringArray(out.exports)
    || typeof out.entryPoint !== "string") throw new Error(source + "：需要单文件 ESM 制品");
  for (const member of members) {
    if (!out.exports.includes(member)) throw new Error(source + "：缺少导出 " + member);
  }
  const entry = report.inputs[out.entryPoint];
  // 无依赖的独立模块无需改写，保留源字节及其摘要。
  if (source.endsWith(".mjs") && object(entry) && Array.isArray(entry.imports) && !entry.imports.length) {
    await copyFile(source, target);
  }
  // 固定组合的临时入口在报告中还原为声明它的请求文件。
  const inputs = Object.keys(out.inputs).map(name =>
    name === out.entryPoint ? relative(base, source).split(sep).join("/") : name);
  return { inputs, exports: out.exports, sha256: hash("sha256", await readFile(target)) };
}

export async function build({ file, args }: Project, options: Json = {}) {
  if (args.length > 1 || args[0] === "" || args[0]?.startsWith("-")) throw new Error("用法：build [输出目录]");
  const doc = await readDocument(file);
  if (!object(doc) || !object(doc.exports) || !object(options)) throw new Error(file + "：构建需要 exports");
  checkRuntime(doc.runtime, file);
  const limits = "limits" in doc ? readQuotas(doc.limits, file + " limits", "limits") : undefined;
  const base = dirname(file);
  const dir = args[0] ? resolve(args[0]) : join(base, "dist");
  const { cli = {}, extra = {} } = options;
  if (!object(cli) || !object(extra)) throw new Error("构建请求的 cli 和 extra 需要对象");
  const entries = new Map<string, Entry>();
  const outputs = new Set(["build.json"]);
  function add(name: string, source: string, kind?: EntryKind, member = "default") {
    const entry = resolve(base, source);
    const composition = /\.ya?ml$/i.test(entry) ? kind : undefined;
    if (!composition && !/\.[cm]?[jt]s$/.test(entry)) throw new Error(source + "：需要 JS、TS 模块或 YAML 组合入口");
    const prior = entries.get(name);
    if ((!prior && outputs.has(name.toLowerCase())) ||
        (prior && (prior.source !== entry || prior.composition !== composition))) {
      throw new Error(name + "：制品路径冲突");
    }
    const item = prior ?? { source: entry, composition, members: [], readOnly: false };
    if (kind === "actions") item.members.push(member);
    entries.set(name, item);
    outputs.add(name.toLowerCase());
    return item;
  }

  const exported: Record<string, Record<string, unknown>> = {};
  for (const kind of ["cli", "actions"] as const) {
    const group = doc.exports[kind];
    if (group === undefined) continue;
    if (!object(group)) throw new Error(file + "：exports." + kind + " 需要具名入口");
    const items: Record<string, unknown> = Object.create(null);
    exported[kind] = items;
    for (const [key, value] of Object.entries(group)) {
      const spec = object(value) ? value.module : value;
      const at = file + " exports." + kind + "." + key;
      if (typeof spec !== "string" || !spec) throw new Error(at + "：需要模块路径");
      checkName(key, at);
      if (object(value)) {
        if ("native" in value) throw new Error(at + "：发行入口不能指定 native");
        entryInfo(value, doc, at);
      }
      const { path, member } = moduleParts(spec, at);
      let name: string;
      if (kind === "cli") {
        if (member) throw new Error(at + "：无效的模块导出");
        commandName(key);
        name = filename(Object.hasOwn(cli, key) ? cli[key] : key + ".mjs");
      } else {
        name = filename(basename(path, extname(path)) + ".mjs");
      }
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
  await mkdir(dir, { recursive: true });
  const stage = await mkdtemp(join(dir, ".build-"));
  try {
    const files: Record<string, Awaited<ReturnType<typeof bundle>>> = {};
    const embedded = new Set<string>();
    let locals;
    for (const [name, entry] of entries) {
      const target = join(stage, name);
      let main = entry.source;
      if (entry.composition) {
        locals ??= await compositionBindings(file, doc.plugins, doc.exports.actions);
        main = target + ".js";
        await writeFile(main, await compositionEntry(locals, entry.source, entry.composition, entry.readOnly, embedded, entry.terminal));
      }
      const info = await bundle(base, entry, target, main);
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
  const doc = await readDocument(file);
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
  const plugins = dependencies(embedded.length ? { plugins: Object.fromEntries(imports) } : doc, file);
  for (const [alias, ref] of Object.entries(plugins)) {
    const source = address(file, ref);
    if (source.startsWith("https:")) plugins[alias] = source;
    else {
      const path = relative(feed, source);
      if (isAbsolute(path)) throw new Error(file + " plugins." + alias + "：无法生成相对发行地址");
      plugins[alias] = path.split(sep).join("/");
    }
  }
  const dest = join(feed, version);
  await mkdir(feed, { recursive: true });
  if (lstatSync(manifest, { throwIfNoEntry: false })) {
    const current = await readDocument(manifest);
    if (!object(current) || current.name !== name || !object(current.artifacts)) {
      throw new Error(manifest + "：拒绝覆盖其他项目或作者清单");
    }
  }
  if (lstatSync(dest, { throwIfNoEntry: false })) throw new Error(dest + "：版本已存在，请更换版本");
  const stage = await mkdtemp(join(feed, ".publish-"));
  try {
    const next = join(stage, version);
    await mkdir(next);
    const artifacts: Record<string, { url: string; sha256: string }> = {};
    for (const [key, info] of Object.entries(report.files)) {
      const target = join(next, filename(key));
      await copyFile(join(dir, key), target);
      const sha256 = hash("sha256", await readFile(target));
      if (!object(info) || info.sha256 !== sha256) throw new Error(key + "：制品摘要不符，请重新构建");
      artifacts[key] = { url: "./" + version + "/" + key, sha256 };
    }
    const release = {
      name, version, description, example, runtime, limits,
      plugins: Object.keys(plugins).length ? plugins : undefined,
      exports: report.exports, artifacts: { default: artifacts },
    };
    const pending = join(stage, "jr.yaml");
    await writeFile(pending, stringify(release));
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
