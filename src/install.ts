import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ArtifactChecks, checkDirectory, materializeArtifact, regularFile } from "./artifact-store.ts";
import { checkSchemas, digest } from "./bindings.ts";
import { bindingOptions, checkName, moduleParts } from "./config.ts";
import {
  address, checkRuntime, commandName, document, exactVersion, isPackageRef, isProjectSource, locked, projectName,
  manifestLocation, matchingVersions, release, sameLocation, satisfies, type NamedProject, type Pin, type Pins, type ProjectRef,
} from "./install-release.ts";
import { absent, home, lockedLocation, namedRelease } from "./install-sources.ts";
import { hasOwnCommands, readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { projectState, readText, replace, saveState } from "./install-state.ts";
import { planPackage } from "./install-packages.ts";
import { object } from "./model.ts";
import { findPackageProject, resolvePackageProject } from "./package-project.ts";
import { withPnpm } from "./pnpm.ts";
import { candidateCommands, listProject } from "./project.ts";
import { inCurrentPath } from "./setup.ts";
import { commandTarget } from "./structured.ts";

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

export function directory(pin: Pin) {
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
  const project = sameLocation(resolve(file), join(home(), "jr.yaml")) ? "" : " --project <项目目录>";
  return "global-jr " + command + project;
}

type Materialization = { install: true } | { repair: string };

async function materialize(pin: Pin, mode: Materialization, checks = new ArtifactChecks()): Promise<string> {
  const install = "install" in mode;
  if (install) checkRevision(await cachedVersion(identity(pin), pin.version), pin);
  const dir = directory(pin);
  const file = join(dir, "jr.yaml");
  const { source, sourceName, manifest: path, artifacts, platform, plugins, ...manifest } = pin;
  const sources: Record<string, string> = Object.create(null);
  for (const [alias, child] of Object.entries(plugins)) {
    await materialize(child, mode, checks);
    sources[alias] = child.source;
  }
  try {
    await checkDirectory(dir);
    for (const [path, spec] of Object.entries(artifacts)) {
      await materializeArtifact(join(dir, path), spec, manifestLocation(pin), install, checks);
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
  const project = join(home(), "jr.yaml");
  if (!await regularFile(project)) return Object.create(null);
  return declaredPins(await readProjectDefinition(project));
}

async function declaredPins({ file, refs }: ProjectDefinition) {
  const pins = await readLock(join(dirname(file), "jr.lock"));
  const declared: Pins = Object.create(null);
  for (const [name, ref] of Object.entries(refs)) {
    const pin = pins[name];
    if (pin && matches(pin, ref, file) && compatible(pin, ref)) declared[name] = await localized(file, pin);
  }
  return declared;
}

function matches(pin: Pin, ref: ProjectRef, file: string) {
  if (isPackageRef(ref)) return false;
  if (typeof ref !== "string") {
    return !!pin.sourceName && pin.name === ref.project && (!ref.source || ref.source === pin.sourceName);
  }
  if (pin.sourceName) return false;
  return pin.source === ref || sameLocation(address(file, pin.source), address(file, ref));
}

function compatible(pin: Pin, ref: ProjectRef) {
  return typeof ref === "string" || !isPackageRef(ref) && (!ref.version || satisfies(pin.version, ref.version));
}

async function localized(file: string, pin: Pin) {
  return localize(await lockedLocation(file, pin), pin);
}

export type ResolvedProject =
  | { file: string; doc: Awaited<ReturnType<typeof document>>; packageVersion?: string; pin?: never; origin?: never }
  | { file: string; pin: Pin; origin: string | NamedProject; doc?: never; packageVersion?: never };

// 普通调用和托管共用选版。托管摘要还需包含实际选中的逻辑源，即使声明省略了 source。
export async function findProjectSource(projectFile: string, alias: string, ref: ProjectRef, version?: string): Promise<ResolvedProject | undefined> {
  const pins = await readLock(join(dirname(projectFile), "jr.lock"));
  const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
  if (isPackageRef(ref)) {
    if (pin) throw new Error(alias + "：package 与 jr.lock 的发行来源冲突，请先移除旧绑定或更换别名");
    if (version !== undefined) throw new Error(alias + "：package 版本由 pnpm 管理，不能用 --version 临时选版");
    const selected = ref.optional ? await findPackageProject(projectFile, ref.package) : await resolvePackageProject(projectFile, ref.package);
    if (!selected) return undefined;
    return { ...selected, doc: await document(selected.file) };
  }
  if (version !== undefined && !exactVersion(version)) throw new Error(alias + "：需要精确版本：" + version);
  if (pin && !matches(pin, ref, projectFile)) {
    throw new Error(alias + "：来源已变化，请运行 " + managementCommand(projectFile, "update " + alias));
  }
  const location = typeof ref === "string" ? address(projectFile, ref) : undefined;
  // 本地作者清单可以直接使用，读取源码项目不依赖本机发行登记。项目锁仍然优先。
  if (!pin && location && !location.startsWith("https:")) {
    const local = await document(location).catch(absent);
    if (!local) throw new Error(alias + "：找不到本地清单 " + location + "，请检查目录或恢复原文件");
    if (!("artifacts" in local) && !("versions" in local)
      && (!version || (await readProjectDefinition(location, local)).version === version)) {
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

// 显式选择缺席的可选包仍是错误；列表使用 findProjectSource 自行跳过。
export async function selectProject(projectFile: string, alias: string, ref: ProjectRef, version?: string) {
  const selected = await findProjectSource(projectFile, alias, ref, version);
  if (!selected) throw new Error(alias + "：可选依赖 " + (isPackageRef(ref) ? ref.package : "") + " 未安装");
  return selected;
}

type Target = { alias: string; source: string; module: string } | { alias: string; source?: string; entry: string };
type Commands = Map<string, Target>;

function commands(pins: Pins): Commands {
  const entries: Commands = new Map();
  for (const [alias, pin] of Object.entries(pins)) {
    // 同一作者目录的各版发行清单分居不同目录，归属只取作者键，不取版本。
    const base = dirname(dirname(pin.source));
    const source = !pin.sourceName && dirname(base) === join(home(), "authors")
      && pin.source === join(base, pin.version, "jr.yaml") ? base : identity(pin);
    for (const [name, path] of Object.entries(pin.exports.cli ?? {})) {
      if (entries.has(name)) throw new Error("本机命令重名：" + name);
      entries.set(name, { alias, source, module: join(directory(pin), typeof path === "string" ? path : path.module) });
    }
  }
  return entries;
}

const windows = process.platform === "win32";

async function launcher(name: string, target: Target) {
  const bin = join(home(), "bin");
  await checkDirectory(bin);
  const file = join(bin, commandName(name) + (windows ? ".cmd" : ""));
  if ("entry" in target) {
    // 源码和包每次都由固定的 JR 入口重新分派，既不依赖 PATH 中的 global-jr，也不递归调用短命令。
    const { entry, alias } = target;
    if (!isAbsolute(entry) || /[\0\r\n"]/.test(entry) || !/^[\w][\w.+-]*$/.test(alias)) {
      throw new Error(name + "：无法安全链接，请检查 JR 入口路径和项目别名 " + alias);
    }
    const id = Buffer.from(JSON.stringify({ entry, alias, source: target.source })).toString("base64url");
    const args = ' project run "' + alias + '" "' + name + '"';
    const setup = windows
      ? '@rem jr:' + id + '\r\n@setlocal DisableDelayedExpansion\r\n@set "JR_HOME=%~dp0.."\r\n@set "JR_INVOKED_AS=global-jr"\r\n'
      : '#!/bin/sh\n# jr:' + id + '\nexport JR_HOME="$(dirname "$0")/.."\nexport JR_INVOKED_AS=global-jr\n';
    const display = windows ? '@set "JR_CLI=' + name + '"\r\n' : "export JR_CLI=" + name + "\n";
    const invoke = windows
      ? '@node "' + entry.replaceAll("%", "%%") + '"' + args + ' %*\r\n'
      : "exec node '" + entry.replaceAll("'", "'\\''") + "'" + args + ' "$@"\n';
    return { file, body: setup + display + invoke, legacy: setup + invoke };
  }
  const path = relative(bin, target.module);
  const body = windows
    ? '@setlocal\r\n@set "JR_INVOKED_AS=' + name + '"\r\n@node "%~dp0' + path + '" %*\r\n'
    : '#!/bin/sh\nexport JR_INVOKED_AS=' + name + '\nexec node "$(dirname "$0")/' + path + '" "$@"\n';
  return { file, body };
}

async function managedLink(name: string, target: Target) {
  const { file, body, legacy } = await launcher(name, target);
  if (!(await lstat(file).catch(absent))?.isFile()) return;
  // 旧版源码链接没有 JR_CLI。只认领完整匹配的正文，撤销失败也恢复原版本。
  const current = await readFile(file, "utf8");
  if (current === body || current === legacy) return { file, body: current };
}

async function changeLinks(
  before: Commands, after: Commands, add: string[], save?: () => Promise<void>,
) {
  const undo: (() => Promise<void>)[] = [];
  try {
    for (const [name, target] of before) {
      const next = after.get(name);
      const sameOwner = next && target.alias === next.alias && target.source === next.source
        && ("entry" in target) === ("entry" in next);
      if (sameOwner && ("entry" in target || "module" in next && target.module === next.module)) continue;
      const link = await managedLink(name, target);
      if (!link) continue;
      const { file, body } = link;
      await unlink(file);
      undo.push(() => writeFile(file, body, { flag: "wx", mode: 0o755 }));
      // 旧工具不再提供命令时撤销部署；同名的新工具必须显式 link。
      if (sameOwner && !add.includes(name)) add.push(name);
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
      undo.push(async () => {
        const current = await lstat(file).catch(absent);
        if (!current) return;
        if (!current.isFile() || await readFile(file, "utf8") !== body) throw new Error(file + "：写入期间启动器已变化");
        await unlink(file);
      });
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

// 固定制品没有下一轮构建运行时。编译时裁掉作者构建分支，实例读取发行锁无需携带构建器。
declare const __JR_FIXED_MINI__: true;

// 只有显式目录允许构建。锁指向不可变的本机发行清单，更新和补件无需再信任作者目录。
async function installAuthor(dir: string, consumer: string, state: Awaited<ReturnType<typeof projectState>>, old: Pins) {
  const author = await realpath(dir);
  if (author === await realpath(home()).catch(absent)) throw new Error("请把 JR_HOME 设在作者目录之外，避免覆盖项目锁");
  const file = join(author, "jr.yaml");
  if (!(await lstat(file).catch(absent))?.isFile()) throw new Error(dir + "：作者目录需要普通文件 jr.yaml");
  const { doc, name } = await readProjectDefinition(file);
  if ("artifacts" in doc) throw new Error(file + "：请用 global-jr install <发行清单文件> 直接安装");
  projectName(name, file + " name");
  checkName(name, "plugins." + name);
  const root = join(home(), "authors");
  const base = join(root, hash("sha256", file));
  // 构建可能执行资源准备动作。先核实声明和锁都属于本作者，再创建任何暂存或发行目录。
  const ref = state.refs[name];
  const pin = old[name];
  const prior = pin && join(base, pin.version, "jr.yaml");
  if (Object.hasOwn(state.plugins, name) && (typeof ref !== "string" || address(consumer, ref) !== prior)
    || pin && (pin.sourceName || pin.name !== name || address(consumer, pin.source) !== prior)) {
    throw new Error(name + "：已绑定其他来源，请更换别名或先移除原绑定");
  }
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
  const checks = new ArtifactChecks();
  for (const spec of Object.values(next.artifacts)) {
    const target = address(location, spec.url);
    if (!target.startsWith(feed + sep)) throw new Error(target + "：制品不在暂存发行目录中");
    await materializeArtifact(target, spec, location, true, checks);
  }
  await mkdir(base, { recursive: true });
  await rename(feed, dest);
  return next;
}

type Operation = "install" | "add" | "use" | "update" | "remove" | "link" | "unlink";
type Input = { target?: string; source?: string; latest?: boolean; frozenLockfile?: boolean };

// 只按声明解析公开动作。发行依赖取待提交的锁；目录和包取实际的公开表（含多层转导）。
async function checkAction(project: ProjectDefinition, action: string, pins?: Pins) {
  if (Object.hasOwn(project.actions, action)
    || Object.hasOwn(project.plugins, action) && !Object.hasOwn(project.refs, action)) return;
  for (const [alias, ref] of Object.entries(project.refs)) {
    if (action !== alias && !action.startsWith(alias + ".")) continue;
    const pin = pins?.[alias];
    const member = action === alias ? undefined : action.slice(alias.length + 1);
    if (pin) {
      const key = member ?? pin.defaultAction;
      if (key && Object.hasOwn(pin.exports.actions ?? {}, key)) return;
    } else {
      const source = await selectProject(project.file, alias, ref);
      const dependency = await readProjectDefinition(source.file, source.doc);
      const key = member ?? dependency.defaultAction;
      if (key && (await listProject(dependency)).some(item => item.kind === "action" && item.name === key)) return;
    }
  }
  throw new Error(project.file + "：候选依赖未绑定动作 $" + action + "，请核对公开动作和 defaultAction");
}

async function checkConsumer(project: ProjectDefinition, pins: Pins, removed: string[], actions?: Set<string>) {
  const required = new Set<string>();
  if (project.defaultAction) required.add(project.defaultAction);
  const entries = Object.keys(project.cli).length ? await candidateCommands(project, pins) : [];
  for (const entry of entries) {
    if (!entry.targets) continue;
    for (const { manifest, target } of entry.targets.values()) {
      if (!sameLocation(manifest, project.file) || !target.startsWith("$")) continue;
      const action = target.slice(1);
      if (removed.length && !removed.some(alias => action === alias || action.startsWith(alias + "."))) continue;
      required.add(action);
    }
  }
  // 移除时不要求其余工具完整；尚未安装的依赖只在被引用时给出对应的恢复提示。
  for (const action of required) if (!actions?.has(action)) await checkAction(project, action, pins);
}

// 安装只检查声明和入口文件，不 import 业务模块，也不执行作者的脚本。
async function checkEntries(project: ProjectDefinition) {
  const entries = await listProject(project);
  if (project.defaultCli && !entries.some(item => item.kind === "cli" && item.tree && item.name === project.defaultCli)) {
    throw new Error(project.file + " defaultCli：需要已导出的命令树 " + project.defaultCli);
  }
  const paths = new Set<string>();
  const modules = Object.entries(project.plugins).filter(([key]) => !Object.hasOwn(project.refs, key));
  for (const [key, spec] of [...modules, ...Object.entries(project.actions)]) {
    const module = object(spec) ? spec.module : spec;
    if (typeof module === "string") paths.add(resolve(dirname(project.file), moduleParts(module, key).path));
  }
  for (const entry of entries) {
    if (entry.kind === "action") {
      checkSchemas(entry, project.file + " " + entry.name);
    } else if (!entry.tree) paths.add(entry.entry);
    else {
      for (const { target, manifest } of entry.targets.values()) {
        const ref = commandTarget(target, manifest);
        if (ref.kind !== "action") paths.add(resolve(dirname(manifest), ref.path));
        else if (sameLocation(manifest, project.file)) await checkAction(project, ref.action);
      }
    }
  }
  for (const path of paths) {
    if (!await regularFile(path)) {
      throw new Error(project.file + "：入口文件缺失 " + path + "，请检查作者目录并在其中运行 global-jr install --project .");
    }
  }
  return entries;
}

async function liveEntries(project: ProjectDefinition, pins: Pins, global?: Commands, launcherEntry?: string) {
  const tools = [];
  // 加载时私有动作和公开动作共用一张表；换版新增的默认动作也会占用别名本身。
  const actions = new Set(Object.keys(project.actions));
  function register(name: string) {
    if (actions.has(name)) throw new Error(project.file + "：最终名称冲突 " + name);
    actions.add(name);
  }
  for (const key of Object.keys(project.plugins)) if (!Object.hasOwn(project.refs, key)) register(key);
  for (const [alias, ref] of Object.entries(project.refs)) {
    const pin = pins[alias];
    if (pin && isPackageRef(ref)) throw new Error(alias + "：package 与 jr.lock 的发行来源冲突");
    if (pin) {
      if (pin.defaultAction) register(alias);
      for (const key of Object.keys(pin.exports.actions ?? {})) register(alias + "." + key);
      continue;
    }
    if (!isPackageRef(ref) && (typeof ref !== "string" || !isAbsolute(address(project.file, ref)))) continue;
    const source = await findProjectSource(project.file, alias, ref);
    if (!source) continue;
    const dependency = await readProjectDefinition(source.file, source.doc);
    const entries = await checkEntries(dependency);
    const names = entries.filter(item => item.kind === "cli").map(item => item.name);
    if (global) {
      for (const name of names) {
        if (global.has(name)) throw new Error("本机命令重名：" + name + "，请检查 " + alias + " 的公开入口");
        global.set(name, { entry: launcherEntry ?? process.argv[1], alias, source: JSON.stringify(ref) });
      }
    }
    const exported = entries.filter(item => item.kind === "action").map(item => item.name);
    if (dependency.defaultAction) register(alias);
    for (const key of exported) register(alias + "." + key);
    tools.push({ alias, source: source.file, version: dependency.version, commands: names, actions: exported });
  }
  return { tools, actions };
}

async function manageLink(command: "link" | "unlink", target?: string, launcherEntry?: string) {
  const manifest = join(home(), "jr.yaml");
  if (!target || !await regularFile(manifest)) throw new Error(command + " 需要本机公开命令名");
  const project = await readProjectDefinition(manifest);
  const pins = await declaredPins(project);
  const before = command === "unlink" ? await previousCommands(project.file, pins, project.refs) : commands(pins);
  if (command === "link") await liveEntries(project, pins, before, launcherEntry);
  const linked = before.get(target);
  if (!linked && command === "unlink") throw new Error("不是 jr 链接：" + target);
  if (!linked) throw new Error(command + " 需要本机公开命令名");
  if (command === "link" && "entry" in linked && hasOwnCommands(project)) {
    throw new Error(target + "：自定义全局命令环境不能为源码或包创建受管链接；请直接调用全局命令");
  }
  const { file } = await launcher(target, linked);
  if (command === "unlink") {
    await changeLinks(new Map([[target, linked]]), new Map(), []);
  } else {
    for (const pin of Object.values(pins)) {
      if (Object.hasOwn(pin.exports.cli ?? {}, target)) await materialize(pin, { repair: "global-jr install" });
    }
    await changeLinks(before, before, [target]);
  }
  return { command, file, names: [target], inPath: inCurrentPath(dirname(file)) };
}

async function fetchTarget(
  target: string, source: string | undefined, file: string, state: Awaited<ReturnType<typeof projectState>>, old: Pins, use: boolean,
) {
  const { refs } = state;
  if (isProjectSource(target) || /[\\/:]/.test(target) || target.startsWith(".")) {
    if (source !== undefined) throw new Error("--source 仅用于按名称选版");
    let location = address(resolve("jr.yaml"), target);
    for (const [alias, ref] of Object.entries(refs)) {
      if (typeof ref !== "string" || !Object.hasOwn(old, alias) || !matches(old[alias], ref, file)) continue;
      const savedLocation = address(file, old[alias].source);
      if (!sameLocation(savedLocation, location)) continue;
      if (use) return { alias, pin: old[alias], ref };
      // 临时选版按锁中的路径找下载缓存，不能因参数大小写另建一份。
      location = savedLocation;
      break;
    }
    const author = isAbsolute(location) && (await lstat(location).catch(absent))?.isDirectory();
    let pin: Pin;
    if (!author) pin = await directRelease(location);
    else if (typeof __JR_FIXED_MINI__ === "undefined") pin = await installAuthor(location, file, state, old);
    else throw new Error("从作者目录安装需要带构建运行时的 global-jr");
    const alias = projectName(pin.name, "name");
    const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
    if (use && current) {
      const before = address(file, current.source);
      const sameAuthor = author && sameLocation(before, join(dirname(dirname(pin.source)), current.version, "jr.yaml"));
      if (current.sourceName || (!sameLocation(before, pin.source) && !sameAuthor)) {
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
  if (declared && isPackageRef(declared)) throw new Error(alias + "：package 由 pnpm 管理，不能指定 JR 发行来源");
  if (typeof declared === "string") {
    if (source) throw new Error(alias + "：路径依赖不能指定 --source");
    if (use && version) throw new Error(alias + "：路径依赖请直接指定版本清单路径");
    const bound = current && matches(current, declared, file) ? current : undefined;
    const pin = use && bound ? bound : await release(file, bound?.source ?? declared, [], version);
    if (!pin) throw new Error(alias + "：需要带 artifacts 的发行描述");
    return { alias, pin, ref: declared };
  }

  // 先合成用户要求，再决定能否复用锁。沿用的锁定来源不自动变成声明约束。
  if (source && declared?.source && source !== declared.source) {
    throw new Error(alias + "：--source 与声明的 " + declared.source + " 冲突，请先核对来源或更换别名");
  }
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
  file: string, alias: string, ref: string | NamedProject, current: Pin | undefined, refresh: boolean, input: Input,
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
  const pin = typeof ref === "string" ? await release(file, same ? current.source : ref)
    : await namedRelease({
      project: ref.project, source: same ? current.sourceName : ref.source,
      version: input.latest ? undefined : ref.version,
    });
  if (!pin && current) throw new Error(alias + "：已锁项目缺少发行制品，请检查来源");
  if (same && pin && pin.name !== current.name) throw new Error(alias + "：发行项目名不符 " + current.name);
  return pin;
}

// 迁移目录源后，旧启动器仍指向原缓存。只能接管与原锁和启动器正文同时匹配的链接。
async function previousCommands(file: string, pins: Pins, refs: Record<string, ProjectRef>) {
  const entries: Commands = new Map();
  const bin = join(home(), "bin");
  await checkDirectory(bin);
  if (!await lstat(bin).catch(absent)) return entries;
  // 目录可能已失效，包升级也可能已删除命令。按原别名和完整启动器正文认领，绝不凭文件名删除。
  for (const item of await readdir(bin, { withFileTypes: true })) {
    if (!item.isFile() || windows && !item.name.endsWith(".cmd")) continue;
    const name = windows ? item.name.slice(0, -4) : item.name;
    const path = join(bin, item.name);
    if (!/^[\w.-]+$/.test(name) || (await lstat(path)).size > 64 * 1024) continue;
    const id = /^(?:@rem|#) jr:([\w-]+)\r?$/m.exec(await readFile(path, "utf8"))?.[1];
    if (!id) continue;
    let saved: unknown;
    try { saved = JSON.parse(Buffer.from(id, "base64url").toString()); } catch { continue; }
    if (!object(saved) || typeof saved.entry !== "string" || typeof saved.alias !== "string"
      || !Object.hasOwn(refs, saved.alias)) continue;
    if (saved.source !== undefined && typeof saved.source !== "string") continue;
    const target = { entry: saved.entry, alias: saved.alias, source: saved.source };
    if (await managedLink(name, target)) entries.set(name, target);
  }
  for (const [alias, pin] of Object.entries(pins)) {
    if (!Object.keys(pin.exports.cli ?? {}).length) continue;
    const cached = pin.sourceName && !pin.source.startsWith("https:")
      ? await cachedRevisions(identity(pin), pin.version) : [];
    const candidates = cached.length ? cached : [await localized(file, pin)];
    for (const saved of candidates) {
      if (cached.length && digest(localize(saved.source, pin)) !== digest(saved)) continue;
      for (const [name, target] of commands({ [alias]: saved })) {
        if (await managedLink(name, target)) entries.set(name, target);
      }
    }
  }
  return entries;
}

function managementInput(command: Operation, args: Partial<Record<keyof Input, unknown>>): Input {
  const { target: supplied, latest, frozenLockfile } = args;
  if (latest !== undefined && typeof latest !== "boolean") throw new Error("--latest 需要布尔值");
  if (frozenLockfile !== undefined && typeof frozenLockfile !== "boolean") throw new Error("--frozen-lockfile 需要布尔值");
  if (supplied !== undefined && typeof supplied !== "string") throw new Error(command + " 目标需要字符串");
  if (supplied?.trim() === "" || (!supplied && (command === "use" || command === "remove" || command === "add"))) {
    throw new Error(command + " 目标不能为空");
  }
  if (args.source !== undefined && (!supplied || (command !== "install" && command !== "use"))) {
    throw new Error("--source 仅用于按名称选版");
  }
  const source = args.source === undefined ? undefined : projectName(args.source, "--source");
  if (latest && command !== "update") throw new Error("--latest 仅用于 update");
  if (frozenLockfile && (command !== "install" || supplied)) throw new Error("--frozen-lockfile 仅用于按锁恢复");
  // 按调用目录解析 file:，接入和结果筛选使用同一个目标。
  const local = command === "add" && supplied?.startsWith("file:") ? supplied.slice(5) : undefined;
  if (local?.trim() === "") throw new Error("add file: 需要本地包路径");
  const target = local === undefined ? supplied : resolve(local);
  return { target, source, latest, frozenLockfile };
}

export async function manageProject(
  command: Operation, args: Partial<Record<keyof Input, unknown>>,
  location: string | { projectFile?: string; resources?: string; launcherEntry?: string } = {},
) {
  const { projectFile, resources, launcherEntry } = typeof location === "string" ? { projectFile: location } : location;
  const input = managementInput(command, args);
  const { target, source, latest, frozenLockfile } = input;
  if ((command === "link" || command === "unlink") && projectFile !== undefined) {
    throw new Error(command + " 只作用于全局环境");
  }
  await checkDirectory(home());
  if (command === "link" || command === "unlink") return manageLink(command, target, launcherEntry);

  const file = projectFile === undefined ? join(home(), "jr.yaml") : resolve(projectFile);
  const lock = join(dirname(file), "jr.lock");
  const original = await readText(file);
  if (projectFile !== undefined && original === undefined && command !== "add"
    && (command === "use" || !await regularFile(join(dirname(file), "package.json")))) {
    throw new Error(file + "：找不到项目清单");
  }
  const state = await projectState(file, original);
  checkRuntime(state.doc.runtime, file);
  const previous = await readText(lock);
  const saved = previous === undefined ? undefined : locked(previous, lock);
  if (saved && "source" in saved) throw new Error(lock + "：不能将发行缓存当作使用方项目管理");
  const old: Pins = saved?.plugins ?? Object.create(null);
  const pnpm = await planPackage(file, state, old, command, input);
  const plugins: Pins = Object.assign(Object.create(null), target ? old : {});
  const projects: string[] = [];
  const checks = new ArtifactChecks();
  const releases: { alias: string; source: string; previousVersion?: string; version?: string }[] = [];

  async function prepare(alias: string, pin: Pin) {
    if (Object.hasOwn(old, alias)) checkRevision(old[alias], pin);
    projects.push(await materialize(await localized(file, pin), { install: true }, checks));
    plugins[alias] = pin;
    const previousVersion = old[alias]?.version;
    releases.push({
      alias, source: pin.sourceName ?? pin.source, version: pin.version,
      ...(previousVersion === undefined ? {} : { previousVersion }),
    });
  }

  if (target && !pnpm && (command === "install" || command === "use")) {
    const { alias, pin, ref } = await fetchTarget(target, source, file, state, old, command === "use");
    checkName(alias, "plugins." + alias);
    const existing = state.refs[alias];
    const bindPath = command === "use" && typeof ref === "string" && !Object.hasOwn(old, alias);
    if (existing && (isPackageRef(existing) || bindPath &&
      (typeof existing !== "string" || !sameLocation(address(file, existing), address(file, ref))))) {
      throw new Error(alias + "：已绑定其他来源，请更换别名或先移除原绑定");
    }
    if (command === "use") state.change(alias, ref);
    await prepare(alias, pin);
    if (command === "install") return { name: pin.name, version: pin.version, projects };
  } else if (!target || !pnpm && command !== "add") {
    if (target && !Object.hasOwn(state.refs, target)) throw new Error(file + "：没有依赖 " + target);
    if (command === "remove" && target) {
      state.change(target);
      const pin = old[target];
      if (pin) releases.push({ alias: target, source: pin.sourceName ?? pin.source, previousVersion: pin.version });
      delete plugins[target];
    } else {
      for (const [alias, ref] of Object.entries(state.refs)) {
        if (isPackageRef(ref) || target && target !== alias) continue;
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
  // JR 的声明、锁和链接最后一起提交；失败先撤销 JR 写入，再由 withPnpm 恢复模块和包管理器文件。
  async function apply() {
    const packages = await pnpm?.apply();
    const { next, project } = await state.render();
    const result = frozenLockfile || digest(old) === digest(plugins) ? previous : JSON.stringify({ plugins }, null, 2);
    const save = () => saveState(file, original, next, lock, previous, result);
    const removed = Object.keys(state.refs).filter(alias => !Object.hasOwn(project.refs, alias));
    const active: Commands | undefined = projectFile === undefined ? new Map() : undefined;
    if (active && command !== "remove") {
      const pins: Pins = Object.create(null);
      for (const [alias, pin] of Object.entries(plugins)) pins[alias] = await localized(file, pin);
      for (const [name, link] of commands(pins)) active.set(name, link);
    }
    const live = command === "remove" ? undefined : await liveEntries(project, plugins, active, launcherEntry);
    await checkConsumer(project, plugins, removed, live?.actions);
    const packageAliases = new Set(packages?.map(pkg => pkg.alias));
    const sourceManifest = target && !pnpm && command === "add" ? resolve(target, "jr.yaml") : undefined;
    const tools = live?.tools.filter(tool => {
      if (!target) return true;
      if (pnpm) return packageAliases.has(tool.alias);
      if (sourceManifest) return sameLocation(tool.source, sourceManifest);
      return tool.alias === target;
    });
    if (active) {
      const before = await previousCommands(file, old, state.refs);
      if (target) {
        // 全局校验会看见其他工具，但定向操作只能协调本次涉及的链接。
        const affected = new Set([...removed, ...releases.map(item => item.alias), ...(tools ?? []).map(item => item.alias)]);
        if (!pnpm && command === "update") affected.add(target);
        const changedPackages = new Set(packages?.map(item => item.name));
        for (const [alias, ref] of Object.entries(project.refs)) {
          if (isPackageRef(ref) && changedPackages.has(ref.package)) affected.add(alias);
        }
        for (const [name, link] of before) {
          const replacement = active.get(name);
          // 新目标接手旧名时撤销旧链接，但不将它自动转成新工具的链接。
          if (!affected.has(link.alias) && (!replacement || !affected.has(replacement.alias))) before.delete(name);
        }
      }
      await changeLinks(before, active, [], save);
    } else {
      await save();
    }
    return {
      projects,
      ...(next === undefined ? {} : { file }),
      ...(result === undefined ? {} : { lock }),
      ...(releases.length ? { releases } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(packages?.length ? { packages: packages.map(({ name, previousVersion, version, alias }) => ({
        name,
        ...(previousVersion === undefined ? {} : { previousVersion }),
        ...(version === undefined ? {} : { version }),
        ...(alias === undefined ? {} : { alias }),
      })) } : {}),
    };
  }
  if (projectFile === undefined && (pnpm || command === "add")) await mkdir(home(), { recursive: true });
  return pnpm ? withPnpm(pnpm.input, apply, resources) : apply();
}
