import { hash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { build, publish } from "../plugins/build/index.ts";
import { checkSchemas, digest } from "./bindings.ts";
import { bindingOptions } from "./config.ts";
import {
  address, checkRuntime, commandName, dependencies, document, download, isProjectSource, locked, projectName,
  release, type Pin, type Pins, type ProjectRef,
} from "./install-release.ts";
import { absent, directoryManifest, home, lockedLocation, namedRelease } from "./install-sources.ts";

// 不让缓存或 bin 下已有的目录链接把安装写到 JR_HOME 外。
async function checkDirectory(dir: string) {
  let current = home();
  for (const part of relative(current, dir).split(sep)) {
    current = join(current, part);
    const info = await lstat(current).catch(absent);
    if (!info) break;
    if (!info.isDirectory()) throw new Error(current + "：需要普通目录");
  }
}

async function readLock(file: string): Promise<Pins> {
  const text = await readFile(file, "utf8").catch(absent);
  return text === undefined ? Object.create(null) : locked(text, file).plugins;
}

async function replace(file: string, data: string | Buffer) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, data, { flag: "wx", flush: true });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(absent);
  }
}

// source 是本机实际清单位置。目录源迁移时，按原父子目录的相对关系展开本机锁。
function localize(source: string, pin: Pin): Pin {
  const moved = isAbsolute(pin.source) && source !== pin.source;
  const plugins: Pins = Object.create(null);
  for (const [alias, child] of Object.entries(pin.plugins)) {
    const ref = moved && isAbsolute(child.source) ? relative(dirname(pin.source), child.source) : child.source;
    plugins[alias] = localize(address(source, ref), child);
  }
  return { ...pin, source, plugins };
}

// 索引允许不同版本指向不同清单。显式选版和托管恢复按源名和项目名查旧版。
function namedKey(source: string, project: string) {
  return JSON.stringify([source, project]);
}

function identity(pin: Pin) {
  return pin.sourceName ? namedKey(pin.sourceName, pin.name) : pin.source;
}

function versionKey(source: string, version: string) {
  return hash("sha256", JSON.stringify([source, version, process.platform, process.arch])).slice(0, 32);
}

function directory(pin: Pin) {
  return join(home(), "cache", versionKey(identity(pin), pin.version), hash("sha256", JSON.stringify(pin)));
}

function checkRevision(before: Pin | undefined, next: Pin) {
  if (!before || identity(before) !== identity(next) || before.version !== next.version) return;
  if (next.sourceName && isAbsolute(next.source) && isAbsolute(before.source) && before.source !== next.source) {
    before = localize(next.source, before);
  }
  if (digest(before) !== digest(next)) {
    throw new Error(next.name + "@" + next.version + " (" + next.source + ")：同版发行内容摘要不符，请更换版本");
  }
}

// 冻结任务可能只剩来源和版本。旧缓存若有多种内容，不能按目录顺序任选一份。
async function cachedVersion(source: string, version: string) {
  const base = join(home(), "cache", versionKey(source, version));
  await checkDirectory(base);
  let found: Pin | undefined;
  for (const name of await readdir(base).catch(absent) ?? []) {
    const file = join(base, name, "jr.lock");
    const raw = await readFile(file, "utf8").catch(absent);
    if (!raw) continue;
    const saved = locked(raw, file);
    if (!("source" in saved) || directory(saved) !== dirname(file)) continue;
    checkRevision(found, saved);
    found = saved;
  }
  return found;
}

async function materialize(pin: Pin, install = false): Promise<string> {
  if (install) checkRevision(await cachedVersion(identity(pin), pin.version), pin);
  const dir = directory(pin);
  const file = join(dir, "jr.yaml");
  const { source, sourceName, artifacts, platform, plugins, ...manifest } = pin;
  const sources: Record<string, string> = Object.create(null);
  for (const [alias, child] of Object.entries(plugins)) {
    await materialize(child, install);
    sources[alias] = child.source;
  }
  try {
    await checkDirectory(dir);
    for (const [path, { url, sha256 }] of Object.entries(artifacts)) {
      const target = join(dir, path);
      if (dirname(target) !== dir) await checkDirectory(dirname(target));
      const data = await readFile(target).catch(absent);
      if (data && hash("sha256", data) === sha256) continue;
      if (!install) throw new Error(path + (data ? " 摘要不符" : " 缺失"));
      const bytes = await download(address(source, url));
      if (hash("sha256", bytes) !== sha256) throw new Error(path + " SHA-256 摘要不符");
      await mkdir(dirname(target), { recursive: true });
      await replace(target, bytes);
    }
    if (install) {
      for (const [name, spec] of Object.entries(pin.exports.actions ?? {})) {
        if (typeof spec === "string") continue;
        const at = "exports.actions." + name;
        checkSchemas(await bindingOptions(spec, dir, at, pin.limits), at);
      }
    }
    // 入口只含公开声明，内部依赖继续用所属项目的锁。最后写锁，供显式选版定位。
    for (const [path, value] of [[file, { ...manifest, plugins: sources }], [join(dir, "jr.lock"), pin]] as const) {
      const expected = JSON.stringify(value);
      if (await readFile(path, "utf8").catch(absent) === expected) continue;
      if (!install) throw new Error(path + " 缺失或内容不符");
      await replace(path, expected);
    }
    return file;
  } catch (cause) {
    throw new Error(pin.name + "@" + pin.version + " (" + source + ")：" +
      (cause instanceof Error ? cause.message : "制品不可用") + "；请运行 jr install 补齐", { cause });
  }
}

async function globalPins() {
  const file = join(home(), "jr.lock");
  const pins = await readLock(file);
  for (const [name, pin] of Object.entries(pins)) pins[name] = localize(address(file, pin.source), pin);
  return pins;
}

export async function globalProjects(): Promise<string[]> {
  const files: string[] = [];
  for (const pin of Object.values(await globalPins())) files.push(await materialize(pin));
  return files;
}

export async function installedSource(
  projectFile: string, alias: string, source: ProjectRef, version?: string,
): Promise<string | undefined> {
  const result = await selectProject(projectFile, alias, source, version);
  return result.pin ? result.file : undefined;
}

function matches(pin: Pin, ref: ProjectRef, file: string) {
  if (typeof ref !== "string") {
    return !!pin.sourceName && pin.name === ref.project && (!ref.source || ref.source === pin.sourceName);
  }
  if (pin.sourceName) return false;
  return pin.source === ref || address(file, pin.source) === address(file, ref);
}

// 普通调用和托管共用选版。托管摘要还需包含实际选中的逻辑源，即使声明省略了 source。
export async function selectProject(projectFile: string, alias: string, ref: ProjectRef, version?: string) {
  const pins = await readLock(join(dirname(projectFile), "jr.lock"));
  const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
  if (pin && !matches(pin, ref, projectFile)) {
    throw new Error(alias + "：来源已变化，请运行 jr update " + alias);
  }
  const location = typeof ref === "string" ? address(projectFile, ref) : undefined;
  let chosen = pin ?? Object.values(await globalPins()).find(item => matches(item, ref, projectFile));
  if (version && chosen?.version !== version) {
    // 查旧版只需要逻辑源；不应先展开当前版本的本机目录。
    const key = typeof ref === "string" ? location
      : chosen ? identity(chosen) : ref.source && namedKey(ref.source, ref.project);
    chosen = key ? await cachedVersion(key, version) : undefined;
  } else if (pin) {
    chosen = localize(await lockedLocation(projectFile, pin), pin);
  }
  if (chosen) {
    const origin = typeof ref === "string" ? ref : { project: chosen.name, source: chosen.sourceName };
    return { file: await materialize(chosen), pin: chosen, origin };
  }
  if (!pin && location && !location.startsWith("https:")) {
    const local = await document(location);
    if (!("artifacts" in local) && (!version || local.version === version)) return { file: location, doc: local };
  }
  const label = typeof ref === "string" ? location : ref.project;
  throw new Error(alias + (version ? "@" + version : "") + " (" + label + ") 未安装；请运行 jr install");
}

async function installDependencies(file: string, update: boolean, target?: string) {
  const lockFile = join(dirname(file), "jr.lock");
  const old = await readLock(lockFile);
  const plugins: Pins = Object.create(null);
  const doc = await document(file);
  checkRuntime(doc.runtime, file);
  const sources = dependencies(doc, file, true);
  if (target && !Object.hasOwn(sources, target)) throw new Error(file + "：没有依赖 " + target);
  for (const [alias, source] of Object.entries(sources)) {
    const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
    const refresh = update && (!target || target === alias);
    const same = current && matches(current, source, file);
    if (current && !refresh && !same) throw new Error(alias + "：来源已变化，请运行 jr update " + alias);
    let pin = current;
    let location: string | undefined;
    if (!pin || refresh) {
      if (typeof source === "string") pin = await release(file, source);
      else {
        const selected = same ? current.sourceName : source.source;
        ({ pin, file: location } = await namedRelease({ project: source.project, source: selected }));
      }
    }
    if (!pin && current) throw new Error(source + "：已锁项目缺少发行制品，请检查来源");
    if (!pin) continue;
    if (current && same && pin.name !== current.name) throw new Error(alias + "：发行项目名不符 " + current.name);
    if (refresh) checkRevision(current, pin);
    await materialize(localize(location ?? await lockedLocation(file, pin), pin), true);
    plugins[alias] = pin;
  }
  if (Object.keys(plugins).length || Object.keys(old).length) await replace(lockFile, JSON.stringify({ plugins }, null, 2));
  return { lock: lockFile, plugins };
}

function commands(pins: Pins) {
  const entries = new Map<string, string>();
  for (const pin of Object.values(pins)) {
    for (const [name, path] of Object.entries(pin.exports.cli ?? {})) {
      if (entries.has(name)) throw new Error("本机命令重名：" + name);
      entries.set(name, join(directory(pin), typeof path === "string" ? path : path.module));
    }
  }
  return entries;
}

const windows = process.platform === "win32";

async function launcher(name: string, target: string) {
  const bin = join(home(), "bin");
  await checkDirectory(bin);
  const file = join(bin, commandName(name) + (windows ? ".cmd" : ""));
  const path = relative(bin, target);
  const body = windows ? '@node "%~dp0' + path + '" %*\r\n'
    : '#!/bin/sh\nexec node "$(dirname "$0")/' + path + '" "$@"\n';
  return { file, body };
}

async function managedLink(name: string, target: string) {
  const { file, body } = await launcher(name, target);
  if ((await lstat(file).catch(absent))?.isFile() && await readFile(file, "utf8") === body) return { file, body };
}

async function changeLinks(
  before: Map<string, string>, after: Map<string, string>, add: string[], save?: () => Promise<void>,
) {
  const undo: (() => Promise<void>)[] = [];
  try {
    for (const [name, target] of before) {
      if (target === after.get(name)) continue;
      const link = await managedLink(name, target);
      if (!link) continue;
      const { file, body } = link;
      await unlink(file);
      undo.push(() => writeFile(file, body, { flag: "wx", mode: 0o755 }));
      if (after.has(name) && !add.includes(name)) add.push(name);
    }
    for (const name of add) {
      const target = after.get(name);
      if (!target) throw new Error("未安装本机命令：" + name);
      const { file, body } = await launcher(name, target);
      await mkdir(dirname(file), { recursive: true });
      if (windows) {
        for (const ext of ["", ".exe", ".bat", ".com", ".ps1"]) {
          if (await lstat(join(dirname(file), name + ext)).catch(absent)) throw new Error("命令已存在：" + name);
        }
      }
      await writeFile(file, body, { flag: "wx", mode: 0o755 });
      undo.push(() => unlink(file));
    }
    await save?.();
  } catch (cause) {
    const errors: unknown[] = [];
    for (const restore of undo.reverse()) {
      try { await restore(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError([cause, ...errors], "命令链接回滚未完成，请检查 " + join(home(), "bin"), { cause });
    throw cause;
  }
}

async function directRelease(file: string) {
  const pin = await release(file, file);
  if (!pin) throw new Error(file + "：需要带 artifacts 的发行描述");
  return localize(file, pin);
}

// 只有显式目录允许构建。锁指向不可变的本机发行清单，更新和补件无需再信任作者目录。
async function installAuthor(plugins: Pins, dir: string) {
  const author = await realpath(dir);
  if (author === await realpath(home()).catch(absent)) throw new Error("请把 JR_HOME 设在作者目录之外，避免覆盖项目锁");
  const file = join(author, "jr.yaml");
  if (!(await lstat(file).catch(absent))?.isFile()) throw new Error(dir + "：作者目录需要普通文件 jr.yaml");
  if ("artifacts" in await document(file)) throw new Error(file + "：请用 jr install <发行清单文件> 直接安装");
  const root = join(home(), "authors");
  const base = join(root, hash("sha256", file));
  await checkDirectory(base);
  await mkdir(root, { recursive: true });
  await using temp = await mkdtempDisposable(join(root, ".install-"));
  // 暂存与最终清单到 root 层数相同，发布生成的相对依赖地址在移动后仍有效。
  const feed = join(temp.path, "feed");
  let published;
  try {
    const { directory } = await build({ file, args: [join(temp.path, "dist")] });
    published = await publish({ file, args: [directory, feed] });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "构建失败";
    throw new Error(file + "：内置构建或发布失败：" + reason +
      "；如需自定义命令，请自行构建、发布后用 jr install <发行清单文件> 安装", { cause });
  }
  const { name, version, manifest } = published;
  const current = plugins[name];
  if (current && (current.sourceName || current.source !== join(base, current.version, "jr.yaml"))) {
    throw new Error(name + "：本机已安装其他来源");
  }
  const dest = join(base, version);
  const source = join(dest, "jr.yaml");
  const next = { ...await directRelease(manifest), source };
  checkRevision(current, next);
  await checkDirectory(dest);
  if (await lstat(dest).catch(absent)) {
    const saved = await directRelease(source);
    if (saved.version !== version) throw new Error(source + "：发行版本不符 " + version);
    checkRevision(saved, next);
    return saved;
  }
  await mkdir(base, { recursive: true });
  await rename(feed, dest);
  return next;
}

async function globalInstall(plugins: Pins, target: string, source?: string) {
  const parent = resolve("jr.yaml");
  const direct = isProjectSource(target) || /[\\/:]/.test(target) || target.startsWith(".")
    || (source === undefined && (await lstat(target).catch(absent))?.isFile());
  if (direct) {
    if (source !== undefined) throw new Error("--source 仅用于按名称安装");
    const location = address(parent, target);
    if (isAbsolute(location) && !isProjectSource(target) && (await lstat(location).catch(absent))?.isDirectory()) {
      return { pin: await installAuthor(plugins, location), author: true };
    }
    const current = Object.values(plugins).find(item => !item.sourceName && item.source === location);
    if (current) return { pin: current };
    const pin = await directRelease(location);
    if (Object.hasOwn(plugins, pin.name)) throw new Error(pin.name + "：本机已安装其他来源");
    return { pin };
  }
  const project = projectName(target, "install");
  const current = Object.hasOwn(plugins, project) ? plugins[project] : undefined;
  if (current) {
    if (!current.sourceName || (source && source !== current.sourceName)) throw new Error(project + "：本机已安装其他来源");
    if (!isAbsolute(current.source)) return { pin: current };
    const file = await directoryManifest(current.sourceName, project);
    return { pin: localize(file, current) };
  }
  const { file, pin } = await namedRelease({ project, source });
  return { pin: localize(file, pin) };
}

export async function manageProject(command: string, args: string[], projectFile?: string): Promise<unknown> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      global: { type: "boolean" }, link: { type: "boolean" }, source: { type: "string", multiple: true },
    },
  });
  const [target] = positionals;
  if (positionals.length > 1 || target?.trim() === "" || (values.link && command !== "install")) {
    throw new Error(command + " 参数有误");
  }
  if (values.source && (command !== "install" || !target || values.source.length !== 1)) {
    throw new Error("--source 仅用于 jr install <名称>，且只能指定一个源");
  }
  if (command === "install" && !target) {
    if (!projectFile || values.global || values.link) throw new Error("install 需要项目 jr.yaml 或发行来源");
    return installDependencies(resolve(projectFile), false);
  }
  if (command === "update" && projectFile && !values.global) return installDependencies(resolve(projectFile), true, target);

  const plugins: Pins = Object.assign(Object.create(null), await globalPins());
  const before = commands(plugins);
  if (command === "link" || command === "unlink") {
    const linked = before.get(target);
    if (!target || !linked) throw new Error(command + " 需要本机公开命令名");
    const { file, body } = await launcher(target, linked);
    if (command === "unlink") {
      if (!(await lstat(file)).isFile() || await readFile(file, "utf8") !== body) throw new Error("不是 jr 链接：" + file);
      await unlink(file);
    } else {
      await globalProjects();
      await changeLinks(before, before, [target]);
    }
    return { command, file };
  }

  const add: string[] = [];
  if (command === "install" && target) {
    const source = values.source && projectName(values.source[0], "--source");
    const { pin, author } = await globalInstall(plugins, target, source);
    plugins[pin.name] = pin;
    if (values.link) {
      for (const name of Object.keys(pin.exports.cli ?? {})) {
        const prior = before.get(name);
        // 已有的受管链接由 changeLinks 在换版时更新，无需再次创建。
        if (author && prior && await managedLink(name, prior)) continue;
        add.push(name);
      }
    }
  } else if (command === "update") {
    if (target && !Object.hasOwn(plugins, target)) throw new Error("未安装项目：" + target);
    for (const [name, { source, sourceName }] of Object.entries(plugins)) {
      if (target && target !== name) continue;
      const { pin, file } = sourceName ? await namedRelease({ project: name, source: sourceName })
        : { pin: await release(source, source), file: source };
      if (pin?.name !== name) throw new Error(source + "：发行项目名不符 " + name);
      const next = localize(file, pin);
      checkRevision(plugins[name], next);
      plugins[name] = next;
    }
  } else throw new Error("未知管理命令：" + command);
  const after = commands(plugins);
  const projects = [];
  for (const pin of Object.values(plugins)) projects.push(await materialize(pin, true));
  const lock = join(home(), "jr.lock");
  await mkdir(home(), { recursive: true });
  await changeLinks(before, after, add, () => replace(lock, JSON.stringify({ plugins }, null, 2)));
  return { projects, bin: join(home(), "bin") };
}
