import { hash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkInlineManifest } from "@just-run/dsl";
import { absent, checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { ArtifactChecks, materializeArtifact } from "./artifact-store.ts";
import { digest } from "@just-run/contracts/json";
import { exactVersion, installedManifest, locked, manifestLocation, matchingVersions, satisfies, type Pin, type Pins } from "./release.ts";
import { address, sameLocation } from "@just-run/paths/location";
import { isPackageRef, type DependencyRef } from "./references.ts";
import { home, lockedLocation } from "./sources.ts";
import { readDependencies } from "./dependencies.ts";
import { readText, replace } from "@just-run/paths/text";

export { home, materializeArtifact };
export { sourceReleases } from "./sources.ts";

export async function readLock(file: string, mode?: "browse"): Promise<Pins> {
  const data = await readText(file);
  return data === undefined ? Object.create(null) : locked(data, file, mode).plugins;
}

// source 是本机实际清单位置。目录源迁移时，按原父子目录的相对关系展开本机锁。
export function localize(source: string, pin: Pin): Pin {
  const moved = isAbsolute(pin.source) && source !== pin.source;
  const plugins: Pins = Object.create(null);
  for (const [alias, child] of Object.entries(pin.plugins)) {
    const ref = moved && isAbsolute(child.source) ? relative(dirname(manifestLocation(pin)), child.source) : child.source;
    const base = pin.manifest ? address(source, pin.manifest) : source;
    plugins[alias] = localize(address(base, ref), child);
  }
  return { ...pin, source, plugins };
}

// 索引允许不同版本指向不同清单。显式选版和托管恢复按源名和项目名查旧版。
function namedKey(source: string, release: string) {
  return JSON.stringify([source, release]);
}

export function identity(pin: Pin) {
  return pin.sourceName ? namedKey(pin.sourceName, pin.name) : pin.source;
}

function cacheRoot(source: string, root = home()) {
  const key = hash("sha256", JSON.stringify([source, process.platform, process.arch])).slice(0, 32);
  return join(root, "cache", key);
}

// 目录名和缓存锁必须来自同一份序列化结果，包含整棵锁定的依赖树。
function cacheEntry(pin: Pin, root: string) {
  const lock = JSON.stringify(pin);
  const dir = join(cacheRoot(identity(pin), root), pin.version, hash("sha256", lock));
  return { dir, lock };
}

export function directory(pin: Pin, root = home()) {
  return cacheEntry(pin, root).dir;
}

// 候选可能来自另一个 JR_HOME。只在 cache/<来源>/<版本>/<锁摘要> 反查本版锁。
export async function cachedManifestPin(file: string) {
  const dir = dirname(file);
  const root = resolve(dir, "../../../..");
  const parts = relativeWithin(join(root, "cache"), dir)?.split(sep);
  if (parts?.length !== 3 || !/^[a-f0-9]{32}$/i.test(parts[0]) || !/^[a-f0-9]{64}$/i.test(parts[2])
    || !sameLocation(file, join(dir, "jr.yaml"))) return;
  await checkDirectory(dir, root);
  if (!await regularFile(file)) throw new Error(file + " 缺失");
  const lock = join(dir, "jr.lock");
  const data = await readText(lock);
  if (data === undefined) throw new Error(lock + " 缺失");
  const pin = locked(data, lock, "browse");
  if (!("source" in pin)) throw new Error(lock + " 内容不符");
  const expected = cacheEntry(pin, root);
  if (!sameLocation(dir, expected.dir) || expected.lock !== data) throw new Error(lock + " 内容不符");
  return pin;
}

export function checkRevision(before: Pin | undefined, next: Pin) {
  if (!before || identity(before) !== identity(next) || before.version !== next.version) return;
  if (next.sourceName && isAbsolute(next.source) && isAbsolute(before.source) && before.source !== next.source) {
    before = localize(next.source, before);
  }
  if (digest(before) !== digest(next)) {
    throw new Error(next.name + "@" + next.version + " (" + next.source + ")：同版发行内容摘要不符，请更换版本");
  }
}

// 冻结任务可能只剩来源和版本。旧缓存若有多种内容，不能按目录顺序任选一份。
export async function cachedRevisions(source: string, version: string, mode?: "browse") {
  const base = join(cacheRoot(source), version);
  await checkDirectory(base, home());
  const found: Pin[] = [];
  for (const name of await readdir(base).catch(absent) ?? []) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const file = join(base, name, "jr.lock");
    await checkDirectory(dirname(file), home());
    if (!await regularFile(file)) continue;
    const saved = locked(await readFile(file, "utf8"), file, mode);
    if (!("source" in saved) || directory(saved) !== dirname(file)) continue;
    checkRevision(found[0], saved);
    found.push(saved);
  }
  return found;
}

export async function cachedVersion(source: string, version: string, mode?: "browse") {
  return (await cachedRevisions(source, version, mode)).at(0);
}

// 缓存锁含本机绝对地址。写回项目时把目录源的子依赖还原为相对路径。
export function relativePin(pin: Pin, source: string): Pin {
  const plugins: Pins = Object.create(null);
  for (const [alias, child] of Object.entries(pin.plugins)) {
    const ref = isAbsolute(child.source)
      ? relative(dirname(manifestLocation(pin)), child.source).split(sep).join("/") : child.source;
    plugins[alias] = relativePin(child, ref);
  }
  return { ...pin, source, plugins };
}

export async function downloaded(source: string, release: string, range = "*") {
  const key = namedKey(source, release);
  const root = cacheRoot(key);
  await checkDirectory(root, home());
  const versions = exactVersion(range) ? [range] : (await readdir(root).catch(absent) ?? []).filter(exactVersion);
  // 下载中断可能留下版本目录；只有最后写入的缓存锁才能证明该版本已下载。
  for (const version of matchingVersions(versions, range)) {
    const pin = await cachedVersion(key, version);
    if (pin) return isAbsolute(pin.source) ? relativePin(pin, release + "/jr.yaml") : pin;
  }
}

export function managementCommand(file: string, command: string) {
  const target = sameLocation(resolve(file), globalManifest()) ? "" : " --in <目录>";
  return "global-jr " + command + target;
}

function manifestText(pin: Pin) {
  const sources: Record<string, string> = Object.create(null);
  for (const [alias, child] of Object.entries(pin.plugins)) sources[alias] = child.source;
  return JSON.stringify(installedManifest(pin, sources));
}

function checkedManifestText(pin: Pin, at: string) {
  const manifest = manifestText(pin);
  checkInlineManifest(manifest, "无法生成安装清单 " + at);
  return manifest;
}

// 本机发行版一旦固定就不能同版替换。先按最终定位的整棵依赖树验收，不写缓存或锁。
export function checkInstallManifests(pin: Pin) {
  for (const child of Object.values(pin.plugins)) checkInstallManifests(child);
  checkedManifestText(pin, pin.name + "@" + pin.version + " (" + manifestLocation(pin) + ")");
}

type Materialization = { validate(pin: Pin, dir: string): void | Promise<void> } | { repair: string; mode?: "browse" };

export async function materialize(pin: Pin, mode: Materialization, checks = new ArtifactChecks()): Promise<string> {
  const install = "validate" in mode;
  const browse = !install && mode.mode === "browse";
  if (install) checkRevision(await cachedVersion(identity(pin), pin.version), pin);
  const { source, artifacts, plugins } = pin;
  // 浏览只核对选中项目的锁和清单。走到子项目时再按它的锁选源。
  if (!browse) for (const child of Object.values(plugins)) await materialize(child, mode, checks);
  try {
    const { dir, lock } = cacheEntry(pin, home());
    const file = join(dir, "jr.yaml");
    // 安装前验收内联后的文本和展开预算；查询仍只比对原文。
    const manifest = install ? checkedManifestText(pin, file) : manifestText(pin);
    await checkDirectory(dir, home());
    if (!browse) {
      for (const [path, spec] of Object.entries(artifacts)) {
        await materializeArtifact(join(dir, path), spec, manifestLocation(pin), install, checks);
      }
    }
    if (install) await mode.validate(pin, dir);
    // 入口只含公开声明，内部依赖继续用所属项目的锁。最后写锁，供显式选版定位。
    for (const [path, expected] of [[file, manifest], [join(dir, "jr.lock"), lock]]) {
      if (await regularFile(path) && await readFile(path, "utf8") === expected) continue;
      if (!install) throw new Error(path + " 缺失或内容不符");
      await replace(path, expected);
    }
    return file;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "制品不可用";
    const hint = install ? "" : "；请运行 " + mode.repair + " 补齐";
    throw new Error(pin.name + "@" + pin.version + " (" + source + ")：" + reason + hint, { cause });
  }
}

export function globalManifest() {
  return join(home(), "jr.yaml");
}

export async function globalFile() {
  const file = globalManifest();
  await checkDirectory(home(), home());
  if (await regularFile(file)) return file;
}

export async function globalPins(): Promise<Pins> {
  const file = await globalFile();
  return file ? declaredPins(await readDependencies(file)) : Object.create(null);
}

export async function declaredPins({ file, refs }: { file: string; refs: Record<string, DependencyRef> }) {
  const pins = await readLock(join(dirname(file), "jr.lock"));
  const declared: Pins = Object.create(null);
  for (const [name, ref] of Object.entries(refs)) {
    const pin = pins[name];
    if (pin && matches(pin, ref, file) && compatible(pin, ref)) declared[name] = await localized(file, pin);
  }
  return declared;
}

export function matches(pin: Pin, ref: DependencyRef, file: string) {
  if (isPackageRef(ref)) return false;
  if (typeof ref !== "string") {
    return !!pin.sourceName && pin.name === ref.release && (!ref.source || ref.source === pin.sourceName);
  }
  if (pin.sourceName) return false;
  return pin.source === ref || sameLocation(address(file, pin.source), address(file, ref));
}

export function compatible(pin: Pin, ref: DependencyRef) {
  return typeof ref === "string" || !isPackageRef(ref) && (!ref.version || satisfies(pin.version, ref.version));
}

export async function localized(file: string, pin: Pin) {
  return localize(await lockedLocation(file, pin), pin);
}
