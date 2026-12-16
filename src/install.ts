import { hash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { checkSchemas, digest } from "./bindings.ts";
import { bindingOptions } from "./config.ts";
import {
  address, checkRuntime, commandName, dependencies, document, download, locked, release, type Pin, type Pins,
} from "./install-release.ts";
import { object } from "./model.ts";

function home() {
  return resolve(process.env.JR_HOME || join(homedir(), ".jr"));
}

function absent(error: unknown) {
  if (!object(error) || error.code !== "ENOENT") throw error;
}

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

// 项目锁保留相对地址；只有本机副本把来源按声明位置展开。
function localize(parent: string, pin: Pin): Pin {
  const source = address(parent, pin.source);
  const plugins = Object.fromEntries(Object.entries(pin.plugins).map(([key, child]) => [key, localize(source, child)]));
  return { ...pin, source, plugins };
}

function versionKey(source: string, version: string) {
  return hash("sha256", JSON.stringify([source, version, process.platform, process.arch])).slice(0, 32);
}

function directory(pin: Pin) {
  return join(home(), "cache", versionKey(pin.source, pin.version), hash("sha256", JSON.stringify(pin)));
}

function checkRevision(before: Pin | undefined, next: Pin) {
  if (before && before.source === next.source && before.version === next.version && digest(before) !== digest(next)) {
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
  if (install) checkRevision(await cachedVersion(pin.source, pin.version), pin);
  const dir = directory(pin);
  const file = join(dir, "jr.yaml");
  const { source, artifacts, platform, plugins, ...manifest } = pin;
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
  for (const [name, pin] of Object.entries(pins)) pins[name] = localize(file, pin);
  return pins;
}

export async function globalProjects(): Promise<string[]> {
  const files: string[] = [];
  for (const pin of Object.values(await globalPins())) files.push(await materialize(pin));
  return files;
}

export async function installedSource(
  projectFile: string, alias: string, source: string, version?: string,
): Promise<string | undefined> {
  const result = await projectSource(projectFile, alias, source, version);
  return typeof result === "string" ? result : undefined;
}

// 已安装的项目返回已核验的入口路径；本地项目沿用选版时读到的清单。
export async function projectSource(projectFile: string, alias: string, source: string, version?: string) {
  const location = address(projectFile, source);
  const pins = await readLock(join(dirname(projectFile), "jr.lock"));
  const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
  if (pin && address(projectFile, pin.source) !== location) {
    throw new Error(alias + "：来源已变化，请运行 jr update " + alias);
  }
  if (pin && (!version || pin.version === version)) return materialize(localize(projectFile, pin));
  const selected = Object.values(await globalPins()).find(item => item.source === location);
  if (selected && (!version || selected.version === version)) return materialize(selected);
  if (version) {
    const saved = await cachedVersion(location, version);
    if (saved) return materialize(saved);
  }
  if (!pin && !location.startsWith("https:")) {
    const local = await document(location);
    if (!("artifacts" in local) && (!version || local.version === version)) return { file: location, doc: local };
  }
  throw new Error(alias + (version ? "@" + version : "") + " (" + location + ") 未安装；请运行 jr install");
}

async function installDependencies(file: string, update: boolean, target?: string) {
  const lockFile = join(dirname(file), "jr.lock");
  const old = await readLock(lockFile);
  const plugins: Pins = Object.create(null);
  const doc = await document(file);
  checkRuntime(doc.runtime, file);
  const sources = dependencies(doc, file);
  if (target && !Object.hasOwn(sources, target)) throw new Error(file + "：没有依赖 " + target);
  for (const [alias, source] of Object.entries(sources)) {
    const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
    const refresh = update && (!target || target === alias);
    if (current && !refresh && current.source !== source) throw new Error(alias + "：来源已变化，请运行 jr update " + alias);
    const pin = current && !refresh ? current : await release(file, source);
    if (!pin && current) throw new Error(source + "：已锁项目缺少发行制品，请检查来源");
    if (!pin) continue;
    if (current && current.source === source && pin.name !== current.name) throw new Error(source + "：发行项目名不符 " + current.name);
    if (refresh) checkRevision(current, pin);
    await materialize(localize(file, pin), true);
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

async function changeLinks(
  before: Map<string, string>, after: Map<string, string>, add: string[], save?: () => Promise<void>,
) {
  const undo: (() => Promise<void>)[] = [];
  try {
    for (const [name, target] of before) {
      if (target === after.get(name)) continue;
      const { file, body } = await launcher(name, target);
      const info = await lstat(file).catch(absent);
      if (!info?.isFile() || await readFile(file, "utf8") !== body) continue;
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

export async function manageProject(command: string, args: string[], projectFile?: string): Promise<unknown> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: { global: { type: "boolean" }, link: { type: "boolean" } },
  });
  const [target] = positionals;
  if (positionals.length > 1 || (values.link && command !== "install")) throw new Error(command + " 参数有误");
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
    const source = address(resolve("jr.yaml"), target);
    const current = Object.values(plugins).find(item => item.source === source);
    const pin = current ?? await release(source, source);
    if (!pin) throw new Error(source + "：需要带 artifacts 的发行描述");
    if (Object.hasOwn(plugins, pin.name) && plugins[pin.name].source !== source) throw new Error(pin.name + "：本机已安装其他来源");
    plugins[pin.name] = localize(source, pin);
    if (values.link) add.push(...Object.keys(pin.exports.cli ?? {}));
  } else if (command === "update") {
    if (target && !Object.hasOwn(plugins, target)) throw new Error("未安装项目：" + target);
    for (const [name, { source }] of Object.entries(plugins)) {
      if (target && target !== name) continue;
      const pin = await release(source, source);
      if (pin?.name !== name) throw new Error(source + "：发行项目名不符 " + name);
      const next = localize(source, pin);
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
