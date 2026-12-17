import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkDirectory, materializeArtifact, regularFile } from "./artifact-store.ts";
import { checkSchemas, digest } from "./bindings.ts";
import { bindingOptions, checkName } from "./config.ts";
import {
  address, checkRuntime, commandName, document, exactVersion, isProjectSource, locked, projectName,
  manifestLocation, matchingVersions, release, satisfies, type NamedProject, type Pin, type Pins, type ProjectRef,
} from "./install-release.ts";
import { absent, home, lockedLocation, namedRelease } from "./install-sources.ts";
import { readProjectDefinition } from "./manifest.ts";
import { projectState, readText, replace, saveState } from "./install-state.ts";

async function readLock(file: string): Promise<Pins> {
  const data = await readText(file);
  return data === undefined ? Object.create(null) : locked(data, file).plugins;
}

// source 是本机实际清单位置。目录源迁移时，按原父子目录的相对关系展开本机锁。
function localize(source: string, pin: Pin): Pin {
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
function namedKey(source: string, project: string) {
  return JSON.stringify([source, project]);
}

function identity(pin: Pin) {
  return pin.sourceName ? namedKey(pin.sourceName, pin.name) : pin.source;
}

function cacheRoot(source: string) {
  const key = hash("sha256", JSON.stringify([source, process.platform, process.arch])).slice(0, 32);
  return join(home(), "cache", key);
}

function directory(pin: Pin) {
  return join(cacheRoot(identity(pin)), pin.version, hash("sha256", JSON.stringify(pin)));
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
async function cachedRevisions(source: string, version: string) {
  const base = join(cacheRoot(source), version);
  await checkDirectory(base);
  const found: Pin[] = [];
  for (const name of await readdir(base).catch(absent) ?? []) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const file = join(base, name, "jr.lock");
    await checkDirectory(dirname(file));
    if (!await regularFile(file)) continue;
    const saved = locked(await readFile(file, "utf8"), file);
    if (!("source" in saved) || directory(saved) !== dirname(file)) continue;
    checkRevision(found[0], saved);
    found.push(saved);
  }
  return found;
}

async function cachedVersion(source: string, version: string) {
  return (await cachedRevisions(source, version)).at(0);
}

// 缓存锁含本机绝对地址。写回项目时把目录源的子依赖还原为相对路径。
function relativePin(pin: Pin, source: string): Pin {
  const plugins: Pins = Object.create(null);
  for (const [alias, child] of Object.entries(pin.plugins)) {
    const ref = isAbsolute(child.source)
      ? relative(dirname(manifestLocation(pin)), child.source).split(sep).join("/") : child.source;
    plugins[alias] = relativePin(child, ref);
  }
  return { ...pin, source, plugins };
}

async function downloaded(source: string, project: string, range = "*") {
  const key = namedKey(source, project);
  const root = cacheRoot(key);
  await checkDirectory(root);
  const versions = exactVersion(range) ? [range] : (await readdir(root).catch(absent) ?? []).filter(exactVersion);
  // 下载中断可能留下版本目录；只有最后写入的缓存锁才能证明该版本已下载。
  for (const version of matchingVersions(versions, range)) {
    const pin = await cachedVersion(key, version);
    if (pin) return isAbsolute(pin.source) ? relativePin(pin, project + "/jr.yaml") : pin;
  }
}

function managementCommand(file: string, command: string) {
  const project = resolve(file) !== join(home(), "jr.yaml") ? " --project <项目目录>" : "";
  return "global-jr " + command + project;
}

type Materialization = { install: true } | { repair: string };

async function materialize(pin: Pin, mode: Materialization): Promise<string> {
  const install = "install" in mode;
  if (install) checkRevision(await cachedVersion(identity(pin), pin.version), pin);
  const dir = directory(pin);
  const file = join(dir, "jr.yaml");
  const { source, sourceName, manifest: path, artifacts, platform, plugins, ...manifest } = pin;
  const sources: Record<string, string> = Object.create(null);
  for (const [alias, child] of Object.entries(plugins)) {
    await materialize(child, mode);
    sources[alias] = child.source;
  }
  try {
    await checkDirectory(dir);
    for (const [path, spec] of Object.entries(artifacts)) {
      await materializeArtifact(join(dir, path), spec, manifestLocation(pin), install);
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

export async function globalPins(): Promise<Pins> {
  await checkDirectory(home());
  const file = join(home(), "jr.lock");
  const pins = await readLock(file);
  const project = join(home(), "jr.yaml");
  if (!await regularFile(project)) return Object.create(null);
  const { refs } = await readProjectDefinition(project);
  const declared: Pins = Object.create(null);
  for (const [name, ref] of Object.entries(refs)) {
    const pin = Object.hasOwn(pins, name) ? pins[name] : undefined;
    if (pin && matches(pin, ref, project) && compatible(pin, ref)) declared[name] = await localized(project, pin);
  }
  return declared;
}

function matches(pin: Pin, ref: ProjectRef, file: string) {
  if (typeof ref !== "string") {
    return !!pin.sourceName && pin.name === ref.project && (!ref.source || ref.source === pin.sourceName);
  }
  if (pin.sourceName) return false;
  return pin.source === ref || address(file, pin.source) === address(file, ref);
}

function compatible(pin: Pin, ref: ProjectRef) {
  return typeof ref === "string" || !ref.version || satisfies(pin.version, ref.version);
}

async function localized(file: string, pin: Pin) {
  return localize(await lockedLocation(file, pin), pin);
}

// 普通调用和托管共用选版。托管摘要还需包含实际选中的逻辑源，即使声明省略了 source。
export async function selectProject(projectFile: string, alias: string, ref: ProjectRef, version?: string) {
  if (version !== undefined && !exactVersion(version)) throw new Error(alias + "：需要精确版本：" + version);
  const pins = await readLock(join(dirname(projectFile), "jr.lock"));
  const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
  if (pin && !matches(pin, ref, projectFile)) {
    throw new Error(alias + "：来源已变化，请运行 " + managementCommand(projectFile, "update " + alias));
  }
  const location = typeof ref === "string" ? address(projectFile, ref) : undefined;
  // 本地作者清单可以直接使用，读取源码项目不依赖本机发行登记。项目锁仍然优先。
  if (!pin && location && !location.startsWith("https:")) {
    const local = await document(location).catch(absent);
    if (local && !("artifacts" in local) && !("versions" in local) && (!version || local.version === version)) {
      return { file: location, doc: local };
    }
  }
  if (pin && !compatible(pin, ref)) throw new Error(alias + "：锁定版本不满足声明，请运行 " + managementCommand(projectFile, "install"));
  // 显式版本也需要本项目的来源授权，不能从本机或别的项目借锁。
  const alternate = pin && version !== undefined && pin.version !== version;
  const repair = managementCommand(projectFile, alternate ? "install " + alias + "@" + version : "install");
  const chosen = pin && (alternate
    ? await cachedVersion(pin.sourceName ? identity(pin) : address(projectFile, pin.source), version)
    : await localized(projectFile, pin));
  if (chosen) {
    if (chosen.name !== pin.name) {
      throw new Error(alias + "@" + chosen.version + "：发行项目名不符，锁定 " + pin.name + "，实际 " + chosen.name);
    }
    const origin = typeof ref === "string" ? ref : { project: chosen.name, source: chosen.sourceName };
    return { file: await materialize(chosen, { repair }), pin: chosen, origin };
  }
  const label = typeof ref === "string" ? location : ref.project;
  throw new Error(alias + (version ? "@" + version : "") + " (" + label + ") 未安装；请运行 " + repair);
}

function commands(pins: Pin[]) {
  const entries = new Map<string, string>();
  for (const pin of pins) {
    for (const [name, path] of Object.entries(pin.exports.cli ?? {})) {
      if (entries.has(name)) throw new Error("本机命令重名：" + name);
      entries.set(name, join(directory(pin), typeof path === "string" ? path : path.module));
    }
  }
  const jr = entries.get("jr");
  if (jr) {
    if (entries.has("global-jr")) throw new Error("本机命令重名：global-jr");
    entries.set("global-jr", jr);
  }
  return entries;
}

const windows = process.platform === "win32";

async function launcher(name: string, target: string) {
  const bin = join(home(), "bin");
  await checkDirectory(bin);
  const file = join(bin, commandName(name) + (windows ? ".cmd" : ""));
  const path = relative(bin, target);
  const body = windows
    ? '@setlocal\r\n@set "JR_INVOKED_AS=' + name + '"\r\n@node "%~dp0' + path + '" %*\r\n'
    : '#!/bin/sh\nexport JR_INVOKED_AS=' + name + '\nexec node "$(dirname "$0")/' + path + '" "$@"\n';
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
async function installAuthor(dir: string) {
  const author = await realpath(dir);
  if (author === await realpath(home()).catch(absent)) throw new Error("请把 JR_HOME 设在作者目录之外，避免覆盖项目锁");
  const file = join(author, "jr.yaml");
  if (!(await lstat(file).catch(absent))?.isFile()) throw new Error(dir + "：作者目录需要普通文件 jr.yaml");
  if ("artifacts" in (await readProjectDefinition(file)).doc) throw new Error(file + "：请用 global-jr install <发行清单文件> 直接安装");
  const root = join(home(), "authors");
  const base = join(root, hash("sha256", file));
  await checkDirectory(base);
  await mkdir(root, { recursive: true });
  await using temp = await mkdtempDisposable(join(root, ".install-"));
  // 暂存与最终清单到 root 层数相同，发布生成的相对依赖地址在移动后仍有效。
  const feed = join(temp.path, "feed");
  let published;
  try {
    const { build, publish } = await import("../plugins/build/index.ts");
    const { directory } = await build({ file, args: [join(temp.path, "dist")] });
    published = await publish({ file, args: [directory, feed] });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "构建失败";
    throw new Error(file + "：内置构建或发布失败：" + reason +
      "；如需自定义命令，请自行构建、发布后用 global-jr install <发行清单文件> 安装", { cause });
  }
  const { version, manifest } = published;
  const dest = join(base, version);
  const source = join(dest, "jr.yaml");
  const staged = await directRelease(manifest);
  const next = { ...staged, source };
  await checkDirectory(dest);
  if (await lstat(dest).catch(absent)) {
    await regularFile(source);
    const saved = await directRelease(source);
    if (saved.version !== version) throw new Error(source + "：发行版本不符 " + version);
    checkRevision(saved, next);
    return saved;
  }
  // 只合并本次内置发布的暂存制品，不把作者源码或外部发行源链接到内容仓。
  const location = manifestLocation(staged);
  for (const spec of Object.values(next.artifacts)) {
    const target = address(location, spec.url);
    if (!target.startsWith(feed + sep)) throw new Error(target + "：制品不在暂存发行目录中");
    await materializeArtifact(target, spec, location, true);
  }
  await mkdir(base, { recursive: true });
  await rename(feed, dest);
  return next;
}

type Operation = "install" | "use" | "update" | "remove" | "link" | "unlink";
type Input = { target?: string; source?: string; latest?: boolean; frozenLockfile?: boolean };

async function manageLink(command: "link" | "unlink", target?: string) {
  const pins = await globalPins();
  const before = commands(Object.values(pins));
  if (target === "global-jr" && before.has("jr")) {
    throw new Error("global-jr 与 jr 成对管理，请运行 global-jr " + command + " jr");
  }
  const linked = target && before.get(target);
  if (!target || !linked) throw new Error(command + " 需要本机公开命令名");
  const { file } = await launcher(target, linked);
  const names = target === "jr" ? ["jr", "global-jr"] : [target];
  if (command === "unlink") {
    const remove = new Map<string, string>();
    for (const name of names) {
      if (!await managedLink(name, linked)) throw new Error("不是 jr 链接：" + name);
      remove.set(name, linked);
    }
    await changeLinks(remove, new Map(), []);
  } else {
    for (const pin of Object.values(pins)) {
      if (Object.hasOwn(pin.exports.cli ?? {}, target)) await materialize(pin, { repair: "global-jr install" });
    }
    await changeLinks(before, before, names);
  }
  return { command, file, names };
}

async function fetchTarget(
  target: string, source: string | undefined, file: string, refs: Record<string, ProjectRef>, old: Pins, use: boolean,
) {
  if (isProjectSource(target) || /[\\/:]/.test(target) || target.startsWith(".")) {
    if (source !== undefined) throw new Error("--source 仅用于按名称选版");
    const location = address(resolve("jr.yaml"), target);
    if (use) {
      for (const [alias, ref] of Object.entries(refs)) {
        if (typeof ref === "string" && address(file, ref) === location && Object.hasOwn(old, alias)
          && matches(old[alias], ref, file)) return { alias, pin: old[alias], ref };
      }
    }
    const author = isAbsolute(location) && (await lstat(location).catch(absent))?.isDirectory();
    const pin = author ? await installAuthor(location) : await directRelease(location);
    const alias = projectName(pin.name, "name");
    const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
    if (use && current) {
      const before = address(file, current.source);
      const sameAuthor = author && before === join(dirname(dirname(pin.source)), current.version, "jr.yaml");
      if (current.sourceName || (before !== pin.source && !sameAuthor)) {
        throw new Error(alias + "：已启用其他来源，请先运行 " + managementCommand(file, "remove " + alias));
      }
    }
    const path = isAbsolute(pin.source) ? relative(dirname(file), pin.source).split(sep).join("/") : pin.source;
    return { alias, pin: relativePin(pin, path), ref: path };
  }

  const [name, version, ...extra] = target.split("@");
  const alias = projectName(name, "target");
  if (extra.length || version !== undefined && !exactVersion(version)) throw new Error(target + "：需要 名称@精确版本");
  const declared = refs[alias];
  const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
  if (typeof declared === "string") {
    if (source) throw new Error(alias + "：路径依赖不能指定 --source");
    if (use && version) throw new Error(alias + "：路径依赖请直接指定版本清单路径");
    const pin = use && current && matches(current, declared, file) ? current : await release(file, declared, [], version);
    if (!pin) throw new Error(alias + "：需要带 artifacts 的发行描述");
    return { alias, pin, ref: declared };
  }

  // 先合成用户要求，再决定能否复用锁。沿用的锁定来源不自动变成声明约束。
  const ref: NamedProject = { ...declared, project: declared?.project ?? alias };
  if (source) ref.source = source;
  if (version) ref.version = version;
  if (use && current && matches(current, ref, file) && compatible(current, ref)) {
    return { alias, pin: current, ref };
  }
  const selected = ref.source ?? (current?.name === ref.project ? current.sourceName : undefined);
  const pin = await namedRelease({ ...ref, source: selected }, use ? downloaded : undefined);
  if (!declared && !version) ref.version = "^" + pin.version;
  return { alias, pin, ref };
}

async function restore(
  file: string, alias: string, ref: ProjectRef, current: Pin | undefined, refresh: boolean, input: Input,
) {
  const same = current && matches(current, ref, file);
  if (current && !same && !refresh) throw new Error(alias + "：来源已变化，请运行 " + managementCommand(file, "update " + alias));
  if (current && !refresh && compatible(current, ref)) return current;
  if (input.frozenLockfile) {
    if (!current && typeof ref === "string") {
      const path = address(file, ref);
      if (isAbsolute(path)) {
        const doc = await document(path);
        if (!("artifacts" in doc) && !("versions" in doc)) return;
      }
    }
    throw new Error(alias + "：--frozen-lockfile 需要匹配声明的锁定版本");
  }
  const pin = typeof ref === "string" ? await release(file, ref)
    : await namedRelease({
      project: ref.project, source: same ? current.sourceName : ref.source,
      version: input.latest ? undefined : ref.version,
    });
  if (!pin && current) throw new Error(alias + "：已锁项目缺少发行制品，请检查来源");
  if (same && pin && pin.name !== current.name) throw new Error(alias + "：发行项目名不符 " + current.name);
  return pin;
}

// 迁移目录源后，旧启动器仍指向原缓存。只能接管与原锁和启动器正文同时匹配的链接。
async function previousCommands(file: string, pins: Pins) {
  const entries = new Map<string, string>();
  const bin = join(home(), "bin");
  await checkDirectory(bin);
  if (!await lstat(bin).catch(absent)) return entries;
  for (const pin of Object.values(pins)) {
    if (!Object.keys(pin.exports.cli ?? {}).length) continue;
    const cached = pin.sourceName && !pin.source.startsWith("https:")
      ? await cachedRevisions(identity(pin), pin.version) : [];
    const candidates = cached.length ? cached : [await localized(file, pin)];
    for (const saved of candidates) {
      if (cached.length && digest(localize(saved.source, pin)) !== digest(saved)) continue;
      for (const [name, target] of commands([saved])) {
        if (await managedLink(name, target)) entries.set(name, target);
      }
    }
  }
  return entries;
}

export async function manageProject(command: Operation, input: Input, projectFile?: string) {
  const { target, source, latest, frozenLockfile } = input;
  if (latest !== undefined && typeof latest !== "boolean") throw new Error("--latest 需要布尔值");
  if (frozenLockfile !== undefined && typeof frozenLockfile !== "boolean") throw new Error("--frozen-lockfile 需要布尔值");
  if (target !== undefined && typeof target !== "string") throw new Error(command + " 目标需要字符串");
  if (target?.trim() === "" || (!target && (command === "use" || command === "remove"))) {
    throw new Error(command + " 目标不能为空");
  }
  if (source !== undefined) {
    if (!target || (command !== "install" && command !== "use")) throw new Error("--source 仅用于按名称选版");
    projectName(source, "--source");
  }
  if (latest && command !== "update") throw new Error("--latest 仅用于 update");
  if (frozenLockfile && (command !== "install" || target)) throw new Error("--frozen-lockfile 仅用于按锁恢复");
  await checkDirectory(home());
  if (command === "link" || command === "unlink") return manageLink(command, target);

  const file = projectFile === undefined ? join(home(), "jr.yaml") : resolve(projectFile);
  const lock = join(dirname(file), "jr.lock");
  const original = await readText(file);
  if (projectFile !== undefined && original === undefined) throw new Error(file + "：找不到项目清单");
  const state = await projectState(file, original);
  checkRuntime(state.doc.runtime, file);
  const previous = await readText(lock);
  if (frozenLockfile && previous === undefined) throw new Error(lock + "：--frozen-lockfile 需要已有锁");
  const saved = previous === undefined ? undefined : locked(previous, lock);
  if (saved && "source" in saved) throw new Error(lock + "：不能将发行缓存当作使用方项目管理");
  const old: Pins = saved?.plugins ?? Object.create(null);
  const plugins: Pins = Object.assign(Object.create(null), target ? old : {});
  const projects: string[] = [];

  async function prepare(alias: string, pin: Pin) {
    if (Object.hasOwn(old, alias)) checkRevision(old[alias], pin);
    projects.push(await materialize(await localized(file, pin), { install: true }));
    plugins[alias] = pin;
  }

  if (target && (command === "install" || command === "use")) {
    const { alias, pin, ref } = await fetchTarget(target, source, file, state.refs, old, command === "use");
    checkName(alias, "plugins." + alias);
    await prepare(alias, pin);
    if (command === "install") return { name: pin.name, version: pin.version, projects };
    state.change(alias, ref);
  } else {
    if (target && !Object.hasOwn(state.refs, target)) throw new Error(file + "：没有依赖 " + target);
    if (command === "remove" && target) {
      state.change(target);
      delete plugins[target];
    } else {
      for (const [alias, ref] of Object.entries(state.refs)) {
        if (target && target !== alias) continue;
        const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
        const pin = await restore(file, alias, ref, current, command === "update", input);
        if (!pin) continue;
        await prepare(alias, pin);
        if (latest && typeof ref !== "string" && !compatible(pin, ref)) {
          state.change(alias, { ...ref, version: exactVersion(ref.version) ? pin.version : "^" + pin.version });
        }
      }
    }
  }
  if (frozenLockfile && Object.keys(old).some(name => !Object.hasOwn(plugins, name))) {
    throw new Error(lock + "：--frozen-lockfile 存在未声明的依赖");
  }
  const next = await state.render();
  if (!frozenLockfile && (previous !== undefined || Object.keys(plugins).length || next !== original)) {
    const save = () => saveState(file, original, next, lock, previous, JSON.stringify({ plugins }, null, 2));
    if (projectFile !== undefined) await save();
    else {
      await mkdir(home(), { recursive: true });
      const active = await Promise.all(Object.values(plugins).map(pin => localized(file, pin)));
      await changeLinks(await previousCommands(file, old), commands(active), [], save);
    }
  }
  return { lock, plugins, projects };
}
