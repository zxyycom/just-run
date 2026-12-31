import { hash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { access, lstat, mkdir, mkdtempDisposable, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { absent, checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { isLockConflict, lockStore } from "@just-run/paths/lock";
import { ArtifactChecks, materializeArtifact } from "@just-run/sources/artifact-store";
import { digest } from "@just-run/contracts/json";
import { checkSchemas } from "@just-run/schema";
import { checkReleaseActions } from "@just-run/actions/read";
import {
  checkRuntime, commandName, document, exactVersion, locked, manifestLocation, release, type Pin,
  type Pins,
} from "@just-run/sources/release";
import { address, sameLocation } from "@just-run/paths/location";
import { isPackageRef, isManifestAddress, registryName, type ReleaseRef, type DependencyRef } from "@just-run/sources/references";
import { home, namedRelease } from "@just-run/sources/sources";
import { localManifest } from "@just-run/sources/project";
import { hasOwnCommands, readAll, type FullManifest } from "@just-run/declarations/manifest";
import { checkStateFile, manifestState, readStateFile, saveState, type StateFile } from "./state.ts";
import {
  differences, explicitRelease, preparedSource, prepareSource, projectImpact, provider, recoveryRecord,
  reverseSource, switchEvidence, switchRequest, verifyCached, type SwitchArgs, type SwitchRequest,
} from "./source-switch.ts";
import { readText } from "@just-run/paths/text";
import { packageAlias, planPackage } from "./package.ts";
import { checkName, moduleParts, object, plainObject, text } from "@just-run/contracts";
import { withPnpm } from "@just-run/pnpm";
import { candidateCommands, listEntries } from "@just-run/declarations/discovery";
import { findDependencySource, selectDependency } from "@just-run/sources/resolve";
import { inCurrentPath } from "./command-path.ts";
import { commandTarget } from "@just-run/cli/mounts";
import {
  cachedRevisions, checkInstallManifests, checkRevision, compatible, declaredPins, directory, downloaded,
  globalManifest, identity, localize, localized, managementCommand, matches, materialize, relativePin,
} from "@just-run/sources/cache";

type Target = { alias: string; source: string; module: string } | { alias: string; source: string; entry: string | undefined };
type Commands = Map<string, Target>;

// 安装会交付选中发行版的整棵依赖树。先检查它，再改缓存；读旧锁不检查其他别名。
function checkReleaseRuntime(pin: Pin) {
  checkRuntime(pin.runtime, manifestLocation(pin));
  for (const child of Object.values(pin.plugins)) checkReleaseRuntime(child);
}

function checkHome(root: string) {
  if (!sameLocation(root, home())) throw new Error(root + "：JR_HOME 已变化，请重新核对目标");
}

// 同一作者目录的各版发行清单分居不同目录，归属只取作者键，不取版本。
function commandOwner(root: string, pin: Pin) {
  const base = dirname(dirname(pin.source));
  return !pin.sourceName && dirname(base) === join(root, "authors")
    && pin.source === join(base, pin.version, "jr.yaml") ? base : identity(pin);
}

function commands(root: string, pins: Pins): Commands {
  checkHome(root);
  const entries: Commands = new Map();
  for (const [alias, pin] of Object.entries(pins)) {
    const cli = Object.entries(pin.exports.cli ?? {});
    if (!cli.length) continue;
    // 同版所有命令共用缓存目录，计算目录需要序列化整棵锁定依赖树。
    const cache = directory(pin);
    const source = commandOwner(root, pin);
    for (const [name, path] of cli) {
      if (entries.has(name)) throw new Error("本机命令重名：" + name);
      entries.set(name, { alias, source, module: join(cache, typeof path === "string" ? path : path.module) });
    }
  }
  return entries;
}

const windows = process.platform === "win32";
const otherExtensions = ["", ".exe", ".bat", ".com", ".ps1"];
const linkAlias = /^[\w][\w.+-]*$/;

function safeEntryPath(entry: unknown): entry is string {
  return typeof entry === "string" && isAbsolute(entry) && !/[\0\r\n"]/.test(entry);
}

function linkFile(root: string, name: string) {
  return join(root, "bin", commandName(name) + (windows ? ".cmd" : ""));
}

// 新建时由调用方声明全局分派能力。旧链接只重建正文，不要求原入口还在。
async function checkEntry(name: string, entry: string | undefined) {
  const hint = "请传入可全局分派的 launcherEntry 绝对路径，或用 global-jr link " + name;
  if (!entry) throw new Error(name + "：链接源码或包命令需要 JR 启动入口，" + hint);
  if (!safeEntryPath(entry)) {
    throw new Error(name + "：JR 启动入口路径不安全，" + hint);
  }
  try {
    if (!(await stat(entry)).isFile()) throw new Error("需要普通文件");
    await access(entry, constants.R_OK);
  } catch (cause) {
    throw new Error(name + "：JR 启动入口不可用 " + entry + "，" + hint, { cause });
  }
}

function launcher(file: string, name: string, target: Target) {
  if ("entry" in target) {
    // 源码和包每次都由固定的 JR 入口重新分派，既不依赖 PATH 中的 global-jr，也不递归调用短命令。
    const { entry, alias } = target;
    if (!entry || !linkAlias.test(alias)) {
      throw new Error(name + "：无法安全链接，请检查 JR 入口路径和项目别名 " + alias);
    }
    const id = Buffer.from(JSON.stringify({ entry, alias, source: target.source })).toString("base64url");
    const args = ' exec --from "' + alias + '" -- "' + name + '"';
    const setup = windows
      ? '@rem jr:' + id + '\r\n@setlocal DisableDelayedExpansion\r\n@set "JR_HOME=%~dp0.."\r\n@set "JR_INVOKED_AS=global-jr"\r\n'
      : '#!/bin/sh\n# jr:' + id + '\nexport JR_HOME="$(dirname "$0")/.."\nexport JR_INVOKED_AS=global-jr\n';
    const display = windows ? '@set "JR_CLI=' + name + '"\r\n' : "export JR_CLI=" + name + "\n";
    const invoke = (args: string) => windows
      ? '@node "' + entry.replaceAll("%", "%%") + '"' + args + ' %*\r\n'
      : "exec node '" + entry.replaceAll("'", "'\\''") + "'" + args + ' "$@"\n';
    // 旧受管短命令可由 unlink 回收；不给旧参数增加一条运行路径。
    const previous = invoke(' project run "' + alias + '" "' + name + '"');
    return { file, body: setup + display + invoke(args), legacy: [setup + previous, setup + display + previous, setup + invoke(args)] };
  }
  const path = relative(dirname(file), target.module);
  const body = windows
    ? '@setlocal\r\n@set "JR_INVOKED_AS=' + name + '"\r\n@node "%~dp0' + path + '" %*\r\n'
    : '#!/bin/sh\nexport JR_INVOKED_AS=' + name + '\nexec node "$(dirname "$0")/' + path + '" "$@"\n';
  return { file, body };
}

type Link = { file: string; body: Buffer; info: BigIntStats };
type LinkedCommands = Map<string, Target & Link>;

function managedLink(name: string, link: Link, target: Target) {
  const { body, legacy } = launcher(link.file, name, target);
  if (link.body.equals(Buffer.from(body)) || legacy?.some(text => link.body.equals(Buffer.from(text)))) {
    return { ...target, ...link };
  }
}

async function checkLink(root: string, { file, body, info }: Link) {
  async function unchanged() {
    await checkDirectory(dirname(file), root);
    const now = await lstat(file, { bigint: true }).catch(absent);
    return now?.isFile() && info.dev === now.dev && info.ino === now.ino
      && info.ctimeNs === now.ctimeNs && info.mode === now.mode && info.size === now.size;
  }
  if (!await unchanged() || !body.equals(await readFile(file)) || !await unchanged()) {
    throw new Error(file + "：命令链接已变化，请核对文件和原绑定后重试");
  }
}

async function removeLink(root: string, link: Link) {
  await checkLink(root, link);
  await unlink(link.file);
}

async function restoreLink(root: string, { file, body, info }: Link) {
  await checkDirectory(dirname(file), root);
  try {
    const mode = Number(info.mode) & 0o777;
    await using handle = await open(file, "wx", mode);
    await handle.writeFile(body);
    if (!windows) await handle.chmod(mode);
  } catch (cause) {
    // 路径已被占用时保留现场，另存撤销前的原文供核对。
    const backup = file + "." + randomUUID() + ".bak";
    await writeFile(backup, body, { flag: "wx", mode: 0o600 });
    throw new Error(file + "：未恢复原链接，请核对备份 " + backup, { cause });
  }
}

async function changeLinks(
  root: string, before: LinkedCommands, after: Commands, add: { name: string; mode?: number }[],
  save?: () => ReturnType<typeof saveState>,
  finish?: (created: readonly Link[]) => Promise<void>,
) {
  checkHome(root);
  const undo: (() => Promise<void>)[] = [];
  const created: Link[] = [];
  try {
    for (const [name, target] of before) {
      const next = after.get(name);
      const sameOwner = next && target.alias === next.alias && target.source === next.source
        && ("entry" in target) === ("entry" in next);
      if (sameOwner && ("entry" in target || "module" in next && target.module === next.module)) continue;
      await removeLink(root, target);
      undo.push(() => restoreLink(root, target));
      // 旧工具不再提供命令时撤销部署；同名的新工具必须显式 link。
      if (sameOwner) add.push({ name });
    }
    // 发行直链不查绑定。换版期间允许暂时无链，不能让新命令先于新锁生效。
    if (save) undo.push(...await save());
    for (const { name, mode } of add) {
      const target = after.get(name);
      if (!target) throw new Error("未安装本机命令：" + name);
      if ("entry" in target) await checkEntry(name, target.entry);
      checkHome(root);
      const { file, body } = launcher(linkFile(root, name), name, target);
      await checkDirectory(dirname(file), root);
      await mkdir(dirname(file), { recursive: true });
      if (windows) {
        for (const ext of otherExtensions) {
          if (await lstat(join(dirname(file), name + ext)).catch(absent)) throw new Error("命令已存在：" + name);
        }
      }
      await using handle = await open(file, "wx", mode ?? 0o755);
      const bytes = Buffer.from(body);
      let complete = false;
      try {
        await handle.writeFile(bytes);
        if (mode !== undefined && !windows) await handle.chmod(mode);
        complete = true;
      } finally {
        // 写到一半也要先撤回占位。只认原句柄的身份和本次正文的字节前缀。
        const info = await handle.stat({ bigint: true });
        const written = complete ? bytes : bytes.subarray(0, Number(info.size));
        const link = { file, body: written, info };
        if (finish) created.push(link);
        undo.push(() => removeLink(root, link));
      }
    }
    if (finish) await finish(created);
  } catch (cause) {
    const errors: unknown[] = [];
    for (const restore of undo.reverse()) {
      try { await restore(); } catch (error) { errors.push(error); }
    }
    const reason = cause instanceof Error ? cause.message : "命令链接操作失败";
    if (errors.length) {
      const details = errors.map(error => error instanceof Error ? error.message : String(error)).join("；");
      throw new AggregateError([cause, ...errors], reason + "；命令链接回滚未完成：" + details
        + "；请保留现场，核对 JR_HOME、声明、锁和链接后再重试", { cause });
    }
    if (undo.length) throw new Error(reason + "；已恢复本次命令链接改动", { cause });
    throw cause;
  }
}

async function directRelease(file: string, source = file) {
  const pin = await release(file, file);
  if (!pin) throw new Error(file + "：需要带 artifacts 的发行描述");
  return localize(source, pin);
}

export type AuthorBuild = (file: string, dist: string, feed: string) => Promise<{ version: string; manifest: string }>;

// 只有显式目录允许构建。锁指向不可变的本机发行清单，更新和补件无需再信任作者目录。
async function installAuthor(dir: string, consumer: string, state: Awaited<ReturnType<typeof manifestState>>, old: Pins, buildAuthor: AuthorBuild) {
  const file = await localManifest(resolve(dir, "jr.yaml"), home());
  if (!file) throw new Error("请把 JR_HOME 设在作者目录之外，避免覆盖项目锁");
  if (!(await lstat(file).catch(absent))?.isFile()) throw new Error(dir + "：作者目录需要普通文件 jr.yaml");
  const { doc, name } = await readAll(file);
  if ("artifacts" in doc) throw new Error(file + "：请用 global-jr install <发行清单文件> 直接安装");
  registryName(name, file + " name");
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
  await checkDirectory(base, home());
  await mkdir(root, { recursive: true });
  await using temp = await mkdtempDisposable(join(root, ".install-"));
  // 暂存与最终清单到 root 层数相同，发布生成的相对依赖地址在移动后仍有效。
  const feed = join(temp.path, "feed");
  let published;
  try {
    published = await buildAuthor(file, join(temp.path, "dist"), feed);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "构建失败";
    throw new Error(file + "：内置构建或发布失败：" + reason +
      "；如需自定义命令，请自行构建、发布后用 global-jr install <发行清单文件> 安装", { cause });
  }
  const { version, manifest } = published;
  const dest = join(base, version);
  const source = join(dest, "jr.yaml");
  // 从暂存清单读发行描述，按移入后的地址定位各层依赖。
  const next = await directRelease(manifest, source);
  await checkDirectory(dest, home());
  if (await lstat(dest).catch(absent)) {
    await regularFile(source);
    const saved = await directRelease(source);
    if (saved.version !== version) throw new Error(source + "：发行版本不符 " + version);
    checkRevision(saved, next);
    return saved;
  }
  // 作者目录安装会在常规 prepare 之前写入内容仓并固定本机发行版。
  checkReleaseRuntime(next);
  checkInstallManifests(next);
  // 只合并本次内置发布的暂存制品，不把作者源码或外部发行源链接到内容仓。
  const location = manifestLocation({ ...next, source: manifest });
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
async function checkAction(definition: FullManifest, action: string, pins?: Pins) {
  if (Object.hasOwn(definition.actions, action)
    || Object.hasOwn(definition.plugins, action) && !Object.hasOwn(definition.refs, action)) return;
  for (const [alias, ref] of Object.entries(definition.refs)) {
    if (action !== alias && !action.startsWith(alias + ".")) continue;
    const pin = pins?.[alias];
    const member = action === alias ? undefined : action.slice(alias.length + 1);
    if (pin) {
      const key = member ?? pin.defaultAction;
      if (key && Object.hasOwn(pin.exports.actions ?? {}, key)) return;
    } else {
      const source = await selectDependency(definition.file, alias, ref);
      const dependency = await readAll(source.file, source.doc);
      const key = member ?? dependency.defaultAction;
      if (key && (await listEntries(dependency)).some(item => item.kind === "action" && item.name === key)) return;
    }
  }
  throw new Error(definition.file + "：候选依赖未绑定动作 $" + action + "，请核对公开动作和 defaultAction");
}

async function checkConsumer(definition: FullManifest, pins: Pins, removed: string[], actions?: Set<string>) {
  const required = new Set<string>();
  if (definition.defaultAction) required.add(definition.defaultAction);
  const entries = Object.keys(definition.cli).length ? await candidateCommands(definition, pins) : [];
  for (const entry of entries) {
    if (!entry.targets) continue;
    for (const { manifest, target } of entry.targets.values()) {
      if (!sameLocation(manifest, definition.file) || !target.startsWith("$")) continue;
      const action = target.slice(1);
      if (removed.length && !removed.some(alias => action === alias || action.startsWith(alias + "."))) continue;
      required.add(action);
    }
  }
  // 移除时不要求其余工具完整；尚未安装的依赖只在被引用时给出对应的恢复提示。
  for (const action of required) if (!actions?.has(action)) await checkAction(definition, action, pins);
}

// 安装只检查声明和入口文件，不 import 业务模块，也不执行作者的脚本。
async function checkEntries(definition: FullManifest) {
  const entries = await listEntries(definition);
  if (definition.defaultCli && !entries.some(item => item.kind === "cli" && item.tree && item.name === definition.defaultCli)) {
    throw new Error(definition.file + " defaultCli：需要已导出的命令树 " + definition.defaultCli);
  }
  const paths = new Set<string>();
  const modules = Object.entries(definition.plugins).filter(([key]) => !Object.hasOwn(definition.refs, key));
  for (const [key, spec] of [...modules, ...Object.entries(definition.actions)]) {
    const module = object(spec) ? spec.module : spec;
    if (typeof module === "string") paths.add(resolve(dirname(definition.file), moduleParts(module, key).path));
  }
  for (const entry of entries) {
    if (entry.kind === "action") {
      checkSchemas(entry, definition.file + " " + entry.name);
    } else if (!entry.tree) paths.add(entry.entry);
    else {
      for (const { target, manifest } of entry.targets.values()) {
        const ref = commandTarget(target, manifest);
        if (ref.kind !== "action") paths.add(resolve(dirname(manifest), ref.path));
        else if (sameLocation(manifest, definition.file)) await checkAction(definition, ref.action);
      }
    }
  }
  for (const path of paths) {
    if (!await regularFile(path)) {
      throw new Error(definition.file + "：入口文件缺失 " + path + "，请检查作者目录并在其中运行 global-jr install --in .");
    }
  }
  return entries;
}

async function liveEntries(definition: FullManifest, pins: Pins, global?: Commands, launcherEntry?: string) {
  const tools = [];
  // 加载时私有动作和公开动作共用一张表；换版新增的默认动作也会占用别名本身。
  const actions = new Set(Object.keys(definition.actions));
  function register(name: string) {
    if (actions.has(name)) throw new Error(definition.file + "：最终名称冲突 " + name);
    actions.add(name);
  }
  for (const key of Object.keys(definition.plugins)) if (!Object.hasOwn(definition.refs, key)) register(key);
  for (const [alias, ref] of Object.entries(definition.refs)) {
    const pin = pins[alias];
    if (pin && isPackageRef(ref)) throw new Error(alias + "：package 与 jr.lock 的发行来源冲突");
    if (pin) {
      if (pin.defaultAction) register(alias);
      for (const key of Object.keys(pin.exports.actions ?? {})) register(alias + "." + key);
      continue;
    }
    if (!isPackageRef(ref) && (typeof ref !== "string" || !isAbsolute(address(definition.file, ref)))) continue;
    const source = await findDependencySource(definition.file, alias, ref);
    if (!source) continue;
    const dependency = await readAll(source.file, source.doc);
    const entries = await checkEntries(dependency);
    const names = entries.filter(item => item.kind === "cli").map(item => item.name);
    if (global && names.length) {
      const binding = JSON.stringify(ref);
      for (const name of names) {
        if (global.has(name)) throw new Error("本机命令重名：" + name + "，请检查 " + alias + " 的公开入口");
        global.set(name, { entry: launcherEntry, alias, source: binding });
      }
    }
    const exported = entries.filter(item => item.kind === "action").map(item => item.name);
    if (dependency.defaultAction) register(alias);
    for (const key of exported) register(alias + "." + key);
    tools.push({ alias, source: source.file, version: dependency.version, commands: names, actions: exported });
  }
  return { tools, actions };
}

function consumerPins(lock: string, previous?: string): Pins {
  const saved = previous === undefined ? undefined : locked(previous, lock);
  if (saved && "source" in saved) throw new Error(lock + "：不能将发行缓存当作使用方项目管理");
  return saved?.plugins ?? Object.create(null);
}

async function manageLink(manifest: string, command: "link" | "unlink", target?: string, launcherEntry?: string) {
  const root = dirname(manifest);
  if (!target) throw new Error(command + " 需要本机公开命令名");
  const file = linkFile(root, target);
  if (command === "unlink") {
    try {
      const original = await readText(manifest);
      if (original === undefined) throw new Error(manifest + " 缺少原绑定");
      const { refs } = await manifestState(manifest, original);
      const lock = join(dirname(manifest), "jr.lock");
      const previous = await readText(lock);
      const before = await previousCommands(manifest, consumerPins(lock, previous), refs, { only: target });
      if (!before.has(target)) throw new Error("没有匹配原绑定、发行锁和完整正文的启动文件");
      if (original !== await readText(manifest) || previous !== await readText(lock)) {
        throw new Error(manifest + " 原绑定或锁已变化");
      }
      await changeLinks(root, before, new Map(), []);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : "核验失败";
      throw new Error(file + "：不是 jr 链接或无法确认归属：" + reason
        + "。请确认 JR_HOME，备份文件，按可信记录核对原别名和来源。获准恢复原绑定后重新比对完整正文，"
        + "仅在吻合时重试 global-jr unlink " + target + "，否则停止。unlink 只撤销链接，remove 会移除整个绑定。", { cause });
    }
  } else {
    if (!await regularFile(manifest)) throw new Error(command + " 需要本机公开命令名");
    const definition = await readAll(manifest);
    const pins = await declaredPins(definition);
    const entries = commands(root, pins);
    await liveEntries(definition, pins, entries, launcherEntry);
    const linked = entries.get(target);
    if (!linked) throw new Error(command + " 需要本机公开命令名");
    if ("entry" in linked && hasOwnCommands(definition)) {
      throw new Error(target + "：自定义全局命令环境不能为源码或包创建受管链接；请直接调用全局命令");
    }
    if ("module" in linked) {
      await checkDirectory(dirname(file), root);
      const pin = pins[linked.alias];
      checkRuntime(pin.runtime, manifestLocation(pin));
      await materialize(pin, { repair: "global-jr install" });
    }
    await changeLinks(root, new Map(), entries, [{ name: target }]);
  }
  return { command, file, names: [target], inPath: inCurrentPath(dirname(file)) };
}

async function fetchTarget(
  target: string, source: string | undefined, file: string, state: Awaited<ReturnType<typeof manifestState>>, old: Pins, use: boolean, buildAuthor?: AuthorBuild,
) {
  const { refs } = state;
  if (isManifestAddress(target) || /[\\/:]/.test(target) || target.startsWith(".")) {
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
    else if (buildAuthor) pin = await installAuthor(location, file, state, old, buildAuthor);
    else throw new Error("从作者目录安装需要带构建运行时的 global-jr");
    const alias = registryName(pin.name, "name");
    const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
    if (use && current) {
      const before = address(file, current.source);
      const sameAuthor = author && sameLocation(before, join(dirname(dirname(pin.source)), current.version, "jr.yaml"));
      if (current.sourceName || (!sameLocation(before, pin.source) && !sameAuthor)) {
        const hint = sameLocation(file, globalManifest()) ? "请用 global-jr switch-source --help 核对换源步骤"
          : "请先运行 " + managementCommand(file, "remove " + alias);
        throw new Error(alias + "：已启用其他来源，" + hint);
      }
    }
    const path = isAbsolute(pin.source) ? relative(dirname(file), pin.source).split(sep).join("/") : pin.source;
    return { alias, pin: relativePin(pin, path), ref: path };
  }

  const [name, version, ...extra] = target.split("@");
  const alias = registryName(name, "target");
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
    const hint = sameLocation(file, globalManifest()) ? "；全局换源见 global-jr switch-source --help" : "";
    throw new Error(alias + "：--source 与声明的 " + declared.source + " 冲突，请先核对来源或更换别名" + hint);
  }
  const ref: ReleaseRef = { ...declared, release: declared?.release ?? alias };
  if (source) ref.source = source;
  if (version) ref.version = version;
  if (use && current && matches(current, ref, file) && compatible(current, ref)) {
    return { alias, pin: current, ref };
  }
  const selected = ref.source ?? (current?.name === ref.release ? current.sourceName : undefined);
  const pin = await namedRelease({ ...ref, source: selected }, use ? downloaded : undefined);
  if (!declared && !version) ref.version = "^" + pin.version;
  return { alias, pin, ref };
}

async function restore(
  file: string, alias: string, ref: string | ReleaseRef, current: Pin | undefined, refresh: boolean, input: Input,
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
      release: ref.release, source: same ? current.sourceName : ref.source,
      version: input.latest ? undefined : ref.version,
    });
  if (!pin && current) throw new Error(alias + "：已锁项目缺少发行制品，请检查来源");
  if (same && pin && pin.name !== current.name) throw new Error(alias + "：发行项目名不符 " + current.name);
  return pin;
}

// 父项目换版可以改变依赖层级和别名。按各版清单展开原锁，以实际来源而非绑定名核对子件。
function lockedDependencies(file: string, old: Pins) {
  // 目录源按本次选择延迟展开，不能要求已经换掉的其他源仍有本机配置。
  const scope = (pin: Pin) => pin.sourceName && !pin.source.startsWith("https:") ? pin.sourceName : undefined;
  const roots = Map.groupBy(Object.values(old), scope);
  const revisions = new Map<string, Pin>();
  const key = (pin: Pin) => JSON.stringify([identity(pin), pin.version, pin.platform]);
  function index(pin: Pin) {
    const id = key(pin);
    const prior = revisions.get(id);
    if (prior) return checkRevision(prior, pin);
    revisions.set(id, pin);
    for (const child of Object.values(pin.plugins)) index(child);
  }
  function check(pin: Pin) {
    const prior = revisions.get(key(pin));
    // 同版摘要已经覆盖整棵子树，只有当前节点换版或换源才要继续向下找。
    if (prior) return checkRevision(prior, pin);
    for (const child of Object.values(pin.plugins)) check(child);
  }
  return async (pin: Pin) => {
    for (const name of [undefined, scope(pin)]) {
      for (const root of roots.get(name) ?? []) index(await localized(file, root));
      roots.delete(name);
    }
    if (revisions.size) check(pin);
  };
}

function sourceTarget(id: string) {
  let saved: unknown;
  try { saved = JSON.parse(Buffer.from(id, "base64url").toString()); } catch { return "链接标记损坏"; }
  if (!object(saved) || !safeEntryPath(saved.entry)
    || typeof saved.alias !== "string" || !linkAlias.test(saved.alias)) return "缺少有效的原入口或别名";
  const { entry, alias, source } = saved;
  if (typeof source !== "string") return "旧链接缺少可核对的来源";
  return { entry, alias, source };
}

function matchesDispatcher(source: string, ref: DependencyRef | undefined, pin: Pin | undefined) {
  return !pin && ref !== undefined && (typeof ref === "string" || isPackageRef(ref)) && JSON.stringify(ref) === source;
}

// 点名撤销只读指定文件。批量协调扫描一次 bin，按原绑定认领，按候选绑定防止改指。
async function previousCommands(
  file: string, pins: Pins, refs: Record<string, DependencyRef>,
  scope: { only: string } | {
    active: Commands; affected?: ReadonlySet<string>; nextRefs: Record<string, DependencyRef>; nextPins: Pins;
  },
) {
  const only = "only" in scope ? scope.only : undefined;
  function affected(name: string, alias: string) {
    if ("only" in scope || !scope.affected || scope.affected.has(alias)) return true;
    // 新目标接手旧名时撤销旧链接，但不将它自动转成新工具的链接。
    const replacement = scope.active.get(name);
    return replacement !== undefined && scope.affected.has(replacement.alias);
  }

  const entries: LinkedCommands = new Map();
  const root = dirname(file);
  const bin = join(root, "bin");
  await checkDirectory(bin, root);
  if (!await lstat(bin).catch(absent)) return entries;
  const files = only ? [basename(linkFile(root, only))] : await readdir(bin);
  const direct = new Map<string, Link>();
  for (const item of files) {
    if (windows && !item.endsWith(".cmd")) continue;
    const name = windows ? item.slice(0, -4) : item;
    try { commandName(name); } catch { continue; }
    const path = join(bin, item);
    const info = await lstat(path, { bigint: true }).catch(absent);
    if (!info?.isFile() || info.size > 64n * 1024n) {
      if (only) throw new Error("缺少普通启动文件或文件过大");
      continue;
    }
    const body = await readFile(path);
    const link = { file: path, body, info };
    const text = body.toString();
    const id = /^(?:@rem|#) jr:([\w-]+)\r?$/m.exec(text)?.[1];
    if (!id) {
      if (text.startsWith(windows ? "@setlocal\r\n" : "#!/bin/sh\nexport JR_INVOKED_AS=")) direct.set(name, link);
      continue;
    }
    const target = sourceTarget(id);
    if (typeof target === "string") {
      if (only) throw new Error(target);
      continue;
    }
    const { alias, source } = target;
    if (!affected(name, alias)) continue;
    const ref = refs[alias];
    if (!matchesDispatcher(source, ref, pins[alias])) {
      const reason = ref ? "plugins." + alias + " 的来源与链接不符" : "缺少原绑定 plugins." + alias;
      if ("only" in scope) throw new Error(reason);
      // 脚本按别名分派，异源以后才导出同名命令也会接管它。无关操作和移除异源仍可进行。
      const next = scope.nextRefs[alias];
      if (next && (!scope.affected || scope.affected.has(alias))
        && !matchesDispatcher(source, next, scope.nextPins[alias]) && managedLink(name, link, target)) {
        throw new Error(path + "：" + reason + "，新来源会接管原命令。请确认 JR_HOME，备份文件，"
          + "按可信记录核对来源，获准恢复原绑定后重新比对完整正文，吻合才执行 global-jr unlink " + name);
      }
      continue;
    }
    const owned = managedLink(name, link, target);
    if (!owned && only) throw new Error("启动文件正文与原绑定不符");
    if (owned) entries.set(name, owned);
  }
  if (!direct.size) return entries;
  // 目录源迁址后，原锁与缓存修订仍可证明旧启动器指向的制品。
  for (const [alias, pin] of Object.entries(pins)) {
    const ref = refs[alias];
    if (!ref || !Object.keys(pin.exports.cli ?? {}).some(name => direct.has(name) && affected(name, alias))
      || !matches(pin, ref, file)) continue;
    const cached = pin.sourceName && !pin.source.startsWith("https:")
      ? await cachedRevisions(identity(pin), pin.version) : [];
    const candidates = cached.length ? cached : [await localized(file, pin)];
    for (const saved of candidates) {
      if (cached.length && digest(localize(saved.source, pin)) !== digest(saved)) continue;
      for (const [name, target] of commands(root, { [alias]: saved })) {
        const link = direct.get(name);
        const owned = link && affected(name, alias) && managedLink(name, link, target);
        if (owned) entries.set(name, owned);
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
  const source = args.source === undefined ? undefined : registryName(args.source, "--source");
  if (latest && command !== "update") throw new Error("--latest 仅用于 update");
  if (frozenLockfile && (command !== "install" || supplied)) throw new Error("--frozen-lockfile 仅用于按锁恢复");
  // 按调用目录解析 file:，接入和结果筛选使用同一个目标。
  const local = command === "add" && supplied?.startsWith("file:") ? supplied.slice(5) : undefined;
  if (local?.trim() === "") throw new Error("add file: 需要本地包路径");
  const target = local === undefined ? supplied : resolve(local);
  return { target, source, latest, frozenLockfile };
}

type ManagementLocation = {
  consumerManifest?: string;
  resources?: string;
  launcherEntry?: string;
  buildAuthor?: AuthorBuild;
};

// 省略消费清单意味着写入全局环境。先拒绝错误的选项，避免把目标拼错当作省略。
function managementLocation(location: string | ManagementLocation): ManagementLocation {
  if (typeof location === "string") return { consumerManifest: text(location, "consumerManifest") };
  if (!plainObject(location)) throw new Error("安装位置需要清单路径或选项对象");
  for (const key of Object.keys(location)) {
    if (!["consumerManifest", "resources", "launcherEntry", "buildAuthor"].includes(key)) {
      throw new Error("安装位置不支持字段 " + key + "，指定使用方清单请用 consumerManifest");
    }
  }
  if (location.consumerManifest !== undefined) text(location.consumerManifest, "consumerManifest");
  return location;
}

async function projectManifest(path: string) {
  const file = resolve(path);
  const global = home();
  const hint = "如需操作全局环境，请确认授权后省略 consumerManifest";
  try {
    const project = await localManifest(file, global);
    if (project) return project;
  } catch (cause) {
    throw new Error(file + "：无法核实项目目录与全局目录 " + global + "，请检查路径、链接和权限", { cause });
  }
  throw new Error(file + "：consumerManifest 不能指向全局环境 " + global + "；" + hint);
}

async function switchSource(file: string, request: SwitchRequest) {
  const { alias } = request;
  const root = dirname(file);
  const lock = join(root, "jr.lock");
  const evidence = switchEvidence();
  const { watch } = evidence;
  await watch(root);
  await watch(file);
  await watch(lock);
  await watch(join(root, "sources.yaml"));
  const original = await readStateFile(file);
  const previous = await readStateFile(lock);
  const state = await manifestState(file, original.text);
  const old = consumerPins(lock, previous.text);
  const binding = explicitRelease(file, alias, state.refs[alias], old[alias]);
  const current = await localized(file, binding.pin);
  checkHome(root);
  checkRuntime(state.doc.runtime, file);
  async function checkCandidate(pin: Pin) {
    const next = await localized(file, pin);
    if (commandOwner(root, current) === commandOwner(root, next) || sameLocation(current.source, next.source)) {
      throw new Error(alias + "：仍为同一来源，请按原声明使用 use 或 update 换版");
    }
    checkReleaseRuntime(next);
    await lockedDependencies(file, old)(next);
    checkHome(root);
    return next;
  }
  if (request.prepare !== undefined) {
    const pin = await checkCandidate(await prepareSource(request.prepare));
    const candidate = await materialize(pin, { validate: checkReleaseActions });
    checkHome(root);
    return { home: root, alias, candidate, ...provider(pin), applied: false };
  }

  // 到这里仅依赖本 Home 的缓存和声明。确认时在全局安装锁内重新走完整预览。
  const selection = "rollback" in request
    ? await reverseSource(file, alias, current, request.rollback, watch)
    : await preparedSource(file, request.candidate, watch);
  const candidate = await checkCandidate(selection.pin);
  await verifyCached(current, watch, "global-jr install");
  await verifyCached(candidate, watch, "global-jr switch-source " + alias + " --prepare <发行清单>");
  state.change(alias, selection.ref);
  const { next, definition } = await state.render();
  checkRuntime(definition.runtime, file);
  const plugins: Pins = Object.assign(Object.create(null), old, { [alias]: selection.pin });
  const result = JSON.stringify({ plugins }, null, 2);
  const cliPins: Pins = Object.create(null);
  for (const [name, pin] of Object.entries(plugins)) {
    if (!Object.keys(pin.exports.cli ?? {}).length) continue;
    cliPins[name] = name === alias ? candidate : await localized(file, pin);
  }
  const active = commands(root, cliPins);
  const live = await liveEntries(definition, plugins, active);
  await checkConsumer(definition, plugins, [], live.actions);
  const commandsChanged = differences(current, candidate, "cli");
  const bin = join(root, "bin");
  await checkDirectory(bin, root);
  if (!await watch(bin) && selection.restore.size) {
    throw new Error(bin + "：原链接目录缺失，请先核对并恢复目录，再预览切回");
  }
  for (const { name } of commandsChanged) await watch(linkFile(root, name));
  const before = await previousCommands(file, old, state.refs, {
    active, affected: new Set([alias]), nextRefs: definition.refs, nextPins: plugins,
  });
  const originalProvider = provider(current, binding.ref);
  for (const link of before.values()) {
    if (link.alias !== alias || !("module" in link)) throw new Error(link.file + "：不是该别名的发行直链，不能接管");
    // 迁址前的缓存足以证明可以撤链，但切回只能重建已经核验的原目录。
    if (!relativeWithin(originalProvider.directory, link.module)) {
      throw new Error(link.file + "：未指向当前锁定目录，请先核对原来源和链接");
    }
  }
  const links = [];
  const originals = [];
  const add = [];
  const changed = new Set([file, lock]);
  for (const { name } of commandsChanged) {
    const path = linkFile(root, name);
    const owned = before.get(name);
    const deployed = await watch(path);
    const target = active.get(name);
    const to = target?.alias === alias && "module" in target ? target.module : null;
    let blocked = deployed && !owned;
    if (windows && (owned || selection.restore.has(name))) {
      for (const ext of otherExtensions) {
        if (await watch(join(bin, name + ext))) blocked = true;
      }
    }
    if (owned) {
      await checkLink(root, owned);
      originals.push({ name, file: path, body: owned.body.toString(), mode: Number(owned.info.mode & 0o777n) });
    }
    const action = blocked ? "blocked" : owned ? to ? "retarget" : "remove"
      : selection.restore.has(name) && to ? "restore" : "none";
    const deploy = action === "retarget" || action === "restore";
    if (deploy) add.push({ name, mode: owned ? Number(owned.info.mode & 0o777n) : selection.restore.get(name) });
    if (owned || deploy) changed.add(path);
    links.push({ name, file: path, action, before: owned && "module" in owned ? owned.module : null, after: deploy ? to : null });
  }
  const projects = [];
  for (const project of request.projects) projects.push(await projectImpact(root, project, current, candidate, watch));
  const report = {
    home: root, alias, before: originalProvider, after: provider(candidate, selection.ref),
    commands: commandsChanged, actions: differences(current, candidate, "actions"), links, projects,
    service: current.name === "just-run" || candidate.name === "just-run"
      ? "具名实例下次启动需要本 Home 唯一导出 global-jr 的 just-run 发行绑定；请另查状态兼容性和备份" : null,
    unassessed: ["未指定项目、PATH 和外部脚本", "动态调用、运行中的服务和业务数据"],
  };
  await evidence.verify();
  checkHome(root);
  const blocked = links.filter(link => link.action === "blocked");
  if (blocked.length) {
    const reason = blocked.map(link => link.file).join("、") + "：同名文件归属不明，不能接管，请核对原绑定和完整启动脚本";
    if (request.confirm !== undefined) throw new Error(reason);
    return { ...report, blocked: reason, applied: false };
  }
  const token = digest({
    report, rollback: "rollback" in request ? request.rollback : null, original: original.text, previous: previous.text,
    originals, next, result, definition: definition.doc, evidence: evidence.fingerprint(),
  });
  if (request.confirm === undefined) return { ...report, token, applied: false };
  if (request.confirm !== token) throw new Error("换源确认值不符或已过期，请重新预览");

  const record = await recoveryRecord(root, alias, original, previous, binding.ref, current, candidate, originals, token);
  const published: StateFile[] = [];
  const removed = links.filter(link => link.action === "remove");
  try {
    await evidence.verify();
    await changeLinks(root, before, active, add,
      async () => {
        await checkDirectory(root, root);
        checkHome(root);
        return saveState(original, next, previous, result, { preserveMode: true, files: published });
      },
      async created => {
        await evidence.verify(changed);
        checkHome(root);
        for (const state of published) await checkStateFile(state);
        for (const link of created) await checkLink(root, link);
        for (const link of removed) {
          if (await lstat(link.file).catch(absent)) throw new Error(link.file + "：撤链后被占用");
        }
        await record.complete();
      });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "换源失败";
    throw new Error(reason + "；请核对原声明、锁、链接和备份 " + record.backup, { cause });
  }
  return { ...report, applied: true, backup: record.backup, rollback: record.rollback };
}

export async function manageDependencies<C extends Operation | "switch-source">(
  command: C, args: C extends "switch-source" ? SwitchArgs : Partial<Record<keyof Input, unknown>>,
  location: string | ManagementLocation = {},
) {
  const { consumerManifest, resources, launcherEntry, buildAuthor } = managementLocation(location);
  if ((command === "link" || command === "unlink" || command === "switch-source") && consumerManifest !== undefined) {
    throw new Error(command + " 只作用于全局环境");
  }
  const manifest = globalManifest();
  const root = dirname(manifest);
  // 锁以 Home 本身命名，避免 lockStore 为缺少绑定的操作创建 Home。
  // pnpm 另锁工作区；这里要等它完成写入或回滚后才能放行其他全局操作。
  await using guards = new AsyncDisposableStack();
  async function lockGlobal() {
    const guard = await lockStore(root).catch((cause: unknown) => {
      if (!isLockConflict(cause)) throw cause;
      throw new Error(root + "：无法独占全局安装环境，请等待其他安装或链接操作完成后重试", { cause });
    });
    guards.defer(guard.unlock);
    await checkDirectory(root, root);
    checkHome(root);
  }
  if (command === "switch-source") {
    const request = switchRequest(args);
    await checkDirectory(root, root);
    if ("confirm" in request && request.confirm !== undefined) {
      if (!await regularFile(manifest)) throw new Error(manifest + "：缺少全局声明，请重新预览");
      await lockGlobal();
    }
    return await switchSource(manifest, request);
  }
  const input = managementInput(command, args);
  const { target, source, latest, frozenLockfile } = input;
  await checkDirectory(root, root);
  const targetedInstall = command === "install" && target;
  if (consumerManifest === undefined && !targetedInstall) await lockGlobal();
  if (command === "link" || command === "unlink") return await manageLink(manifest, command, target, launcherEntry);

  const file = consumerManifest === undefined ? manifest : await projectManifest(consumerManifest);
  async function checkTarget() {
    const current = consumerManifest === undefined ? globalManifest() : await projectManifest(consumerManifest);
    if (!sameLocation(current, file)) throw new Error(file + "：使用方目录已变化，请重新核对目标");
    if (consumerManifest === undefined) await checkDirectory(root, root);
  }
  const lock = join(dirname(file), "jr.lock");
  let original = await readStateFile(file);
  if (consumerManifest !== undefined && original.text === undefined && command !== "add"
    && (command === "use" || !await regularFile(join(dirname(file), "package.json")))) {
    throw new Error(file + "：找不到项目清单");
  }
  let state = await manifestState(file, original.text);
  // install <发行> 只预取。命中包别名（可带 @版本）时，先取锁重读，再核对包和模块。
  if (consumerManifest === undefined && targetedInstall) {
    const ref = state.refs[packageAlias(targetedInstall)];
    if (ref && isPackageRef(ref)) {
      await lockGlobal();
      original = await readStateFile(file);
      state = await manifestState(file, original.text);
    }
  }
  const runtime = checkRuntime(state.doc.runtime, file);
  const previous = await readStateFile(lock);
  const old = consumerPins(lock, previous.text);
  const pnpm = await planPackage(file, state, old, command, input);
  const plugins: Pins = Object.assign(Object.create(null), target ? old : {});
  const manifests: string[] = [];
  const checks = new ArtifactChecks();
  const releases: { alias: string; source: string; previousVersion?: string; version?: string }[] = [];
  let checkDependencies: ReturnType<typeof lockedDependencies> | undefined;

  async function prepare(alias: string, pin: Pin) {
    const current = Object.hasOwn(old, alias) ? old[alias] : undefined;
    let resolved = await localized(file, pin);
    checkReleaseRuntime(resolved);
    if (current && current !== pin && current.version === pin.version && identity(current) === identity(pin)) {
      // 预取缓存还原的相对依赖可能少了 ./。同一目录源按实际清单位置比较，未换版就沿用原锁。
      if (isAbsolute(resolved.source) && current.source === pin.source) {
        const prior = localize(resolved.source, current);
        checkRevision(prior, resolved);
        pin = current;
        resolved = prior;
      } else checkRevision(current, pin);
    } else if (current !== pin) {
      checkDependencies ??= lockedDependencies(file, old);
      await checkDependencies(resolved);
    }
    manifests.push(await materialize(resolved, { validate: checkReleaseActions }, checks));
    plugins[alias] = pin;
    const previousVersion = current?.version;
    releases.push({
      alias, source: pin.sourceName ?? pin.source, version: pin.version,
      ...(previousVersion === undefined ? {} : { previousVersion }),
    });
  }

  if (target && !pnpm && (command === "install" || command === "use")) {
    const { alias, pin, ref } = await fetchTarget(target, source, file, state, old, command === "use", buildAuthor);
    checkName(alias, "plugins." + alias);
    const existing = state.refs[alias];
    const bindPath = command === "use" && typeof ref === "string" && !Object.hasOwn(old, alias);
    if (existing && (isPackageRef(existing) || bindPath &&
      (typeof existing !== "string" || !sameLocation(address(file, existing), address(file, ref))))) {
      throw new Error(alias + "：已绑定其他来源，请更换别名或先移除原绑定");
    }
    if (command === "use") state.change(alias, ref);
    await prepare(alias, pin);
    if (command === "install") return { name: pin.name, version: pin.version, manifests };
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
    // pnpm 可能只改写了清单引用的数据文件，不能用别名或版本变化判断是否需要重读。
    const { next, definition } = await state.render({ refreshData: !!pnpm });
    // runtime 也可能引用本次改写的 plugins 字段，不只受 pnpm 写入影响。
    if (definition.runtime !== runtime) checkRuntime(definition.runtime, file);
    const result = frozenLockfile || digest(old) === digest(plugins) ? previous.text : JSON.stringify({ plugins }, null, 2);
    async function save() {
      await checkTarget();
      return saveState(original, next, previous, result);
    }
    const removed = Object.keys(state.refs).filter(alias => !Object.hasOwn(definition.refs, alias));
    let active: Commands | undefined;
    if (consumerManifest === undefined) {
      const pins: Pins = Object.create(null);
      if (command !== "remove") {
        for (const [alias, pin] of Object.entries(plugins)) pins[alias] = await localized(file, pin);
      }
      active = commands(root, pins);
    }
    const live = command === "remove" ? undefined : await liveEntries(definition, plugins, active, launcherEntry);
    await checkConsumer(definition, plugins, removed, live?.actions);
    const packageAliases = new Set(packages?.map(pkg => pkg.alias));
    const sourceManifest = target && !pnpm && command === "add" ? resolve(target, "jr.yaml") : undefined;
    const tools = live?.tools.filter(tool => {
      if (!target) return true;
      if (pnpm) return packageAliases.has(tool.alias);
      if (sourceManifest) return sameLocation(tool.source, sourceManifest);
      return tool.alias === target;
    });
    if (active) {
      let affected: Set<string> | undefined;
      if (target) {
        // 全局校验会看见其他工具，但定向操作只能协调本次涉及的链接。
        affected = new Set([...removed, ...releases.map(item => item.alias), ...(tools ?? []).map(item => item.alias)]);
        if (!pnpm && command === "update") affected.add(target);
        const changedPackages = new Set(packages?.map(item => item.name));
        for (const [alias, ref] of Object.entries(definition.refs)) {
          if (isPackageRef(ref) && changedPackages.has(ref.package)) affected.add(alias);
        }
      }
      await checkTarget();
      const before = await previousCommands(file, old, state.refs, {
        active, affected, nextRefs: definition.refs, nextPins: plugins,
      });
      await changeLinks(root, before, active, [], save);
    } else {
      await save();
    }
    return {
      manifests,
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
  if (command === "add" || pnpm) {
    await checkTarget();
    if (command === "add" || consumerManifest === undefined) await mkdir(dirname(file), { recursive: true });
  }
  return await (pnpm ? withPnpm(pnpm.input, apply, resources) : apply());
}
