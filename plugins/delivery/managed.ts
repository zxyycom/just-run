import { hash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, cp, lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileSha256 } from "@just-run/paths/fingerprint";
import { readDescription } from "@just-run/declarations/artifact";
import { object } from "@just-run/contracts/values";
import { maxDocumentBytes, parseRequest } from "@just-run/dsl/document";
import {
  deliveryLink, deliveryPath, deliveryPathKey, inside, resolveDeliveryLink, type Identity,
} from "./archive.ts";
import { checkPackageTarget, deliveryTarget, projectManifest, readTarget, runtimePackage, type ProjectInputs, type Target } from "./targets.ts";
import { prepareSite, type SiteOptions } from "./site.ts";

export type InstallationIdentity = Identity;
type Component = { name: string; version: string };
// retained 的目录提供受管文件的路径，但目录本身原属用户，不随制品退役。
type Entry = { type: "file"; hash: string; mode: number; component?: Component; package?: true }
  | { type: "link"; target: string } | { type: "directory"; retained?: true };
type Manifest = Target & { identity: InstallationIdentity; files: Record<string, Entry> };

// 解析的必须是计算摘要的同一份内容。版本供管理员核对，不参与升级身份判断。
async function inspectManifest(file: string, rel: string, size: number, kind: "package" | "project", expected?: string) {
  if (size > maxDocumentBytes) throw new Error(rel + "：清单超过 1 MiB");
  const bytes = await readFile(file);
  const digest = hash("sha256", bytes);
  if (expected !== undefined && digest !== expected) throw new Error(`受管文件已改变: ${rel}`);
  let doc;
  try { doc = parseRequest(bytes.toString("utf8"), /\.json$/i.test(rel) ? "json" : "yaml"); }
  catch (cause) { throw new Error(rel + "：无法解析清单", { cause }); }
  if (kind === "package") checkPackageTarget(doc, rel);
  if (!object(doc)) throw new Error(rel + "：需要清单对象");
  const component = typeof doc.name === "string" && typeof doc.version === "string"
    ? { name: doc.name, version: doc.version } : undefined;
  return { hash: digest, component };
}

async function inspectFile(file: string, rel: string, size: number, inputs?: ProjectInputs) {
  if (runtimePackage(rel, inputs)) return inspectManifest(file, rel, size, "package");
  if (projectManifest(rel, inputs)) return inspectManifest(file, rel, size, "project");
  const digest = await fileSha256(file);
  if (rel === "jr/just-run.min.mjs") {
    const entry = await readDescription(file, "global-jr", []);
    if (entry) return { hash: digest, component: { name: entry.provider, version: entry.version } };
  }
  return { hash: digest };
}

function checkIdentity(value: unknown): asserts value is InstallationIdentity {
  if (!object(value) || (value.kind !== "jr" && value.kind !== "app") || typeof value.name !== "string" || !value.name.trim() ||
      typeof value.version !== "string" || !value.version.trim() || (value.kind === "jr" && value.name !== "just-run")) {
    throw new Error("安装身份无效");
  }
}

async function inspect(root: string, allowSite: boolean, inputs?: ProjectInputs): Promise<Record<string, Entry>> {
  const entries: Record<string, Entry> = Object.create(null);
  const names = new Set<string>();
  async function walk(dir: string, prefix: string): Promise<void> {
    for (const name of await readdir(dir)) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (rel === "settings" && allowSite) {
        const info = await lstat(path.join(dir, name));
        if (!info.isDirectory() || (await readdir(path.join(dir, name))).some((item) => item !== "site.json")) throw new Error("现场设置只允许 settings/site.json");
        const site = path.join(dir, name, "site.json");
        try { if (!(await lstat(site)).isFile()) throw new Error("现场设置必须是普通文件"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("现场设置目录必须包含 site.json"); throw error; }
        continue;
      }
      if (deliveryPathKey(rel) === "settings") throw new Error(`发行内容包含现场设置: ${rel}`);
      const key = deliveryPathKey(rel);
      if (!deliveryPath(rel) || names.has(key)) throw new Error(`发行内容路径无效或重复: ${rel}`);
      names.add(key);
      const absolute = path.join(dir, name);
      const info = await lstat(absolute);
      if (info.isDirectory()) {
        entries[rel] = { type: "directory" };
        await walk(absolute, rel);
      } else if (info.isFile()) {
        entries[rel] = {
          type: "file", mode: info.mode & 0o777, package: inputs?.packages.has(rel) ? true : undefined,
          ...await inspectFile(absolute, rel, info.size, inputs),
        };
      } else if (info.isSymbolicLink()) {
        const target = await readlink(absolute);
        if (!deliveryLink(root, absolute, target)) throw new Error(`链接越界或无效: ${rel}`);
        entries[rel] = { type: "link", target };
      } else throw new Error(`不支持的发行文件类型: ${rel}`);
    }
  }
  await walk(root, "");
  return entries;
}

async function readManifest(directory: string): Promise<Manifest> {
  let value: unknown;
  try {
    const file = path.join(directory, "manifest.json");
    if (!(await lstat(file)).isFile()) throw new Error("不是普通文件");
    value = JSON.parse(await readFile(file, "utf8"));
  } catch (cause) { throw new Error("无法读取有效安装清单 manifest.json", { cause }); }
  if (!object(value) || !object(value.files)) throw new Error("安装清单格式无效");
  checkIdentity(value.identity);
  const target = readTarget(value, "安装清单");
  const files: Manifest["files"] = Object.create(null);
  const names = new Set<string>();
  for (const [name, entry] of Object.entries(value.files)) {
    const key = deliveryPathKey(name);
    if (!deliveryPath(name) || names.has(key) || !object(entry)) throw new Error(`安装清单路径无效或重复: ${name}`);
    names.add(key);
    if (entry.type === "file") {
      const { hash, mode } = entry;
      if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash) || typeof mode !== "number" || !Number.isInteger(mode) || mode < 0 || mode > 0o777) {
        throw new Error(`安装清单文件无效: ${name}`);
      }
      files[name] = { type: "file", hash, mode };
      if (entry.package !== undefined) {
        if (entry.package !== true || !name.startsWith("project/") || !name.endsWith("/package.json")) throw new Error("安装清单包路径无效：" + name);
        files[name].package = true;
      }
    } else if (entry.type === "link") {
      if (!deliveryLink(directory, path.join(directory, name), entry.target)) throw new Error(`安装清单链接无效: ${name}`);
      files[name] = { type: "link", target: entry.target };
    } else if (entry.type === "directory" && (entry.retained === undefined || entry.retained === true)) {
      files[name] = { type: "directory", retained: entry.retained };
    } else throw new Error(`安装清单类型无效: ${name}`);
  }
  for (const name of Object.keys(files)) {
    const parent = path.posix.dirname(name);
    if (parent !== "." && files[parent]?.type !== "directory") throw new Error(`安装清单缺少父目录: ${name}`);
  }
  return { ...target, identity: value.identity, files };
}

async function checkManaged(directory: string, files: Record<string, Entry>, purpose: "run" | "integrity"): Promise<void> {
  const rootReal = await realpath(directory);
  // 父目录总比子路径短，先核对父目录不会把符号链接当成目录遍历。
  const entries = Object.entries(files).sort(([a], [b]) => a.length - b.length);
  for (const [name, expected] of entries) {
    const file = path.join(directory, name);
    const info = await targetInfo(file);
    if (!info) throw new Error(`受管文件缺失: ${name}`);
    if (expected.type === "directory") {
      if (!info.isDirectory()) throw new Error(`受管目录已改变: ${name}`);
    } else if (expected.type === "link") {
      if (!info.isSymbolicLink() || await readlink(file) !== expected.target) throw new Error(`受管链接已改变: ${name}`);
      const target = await resolveDeliveryLink(rootReal, name);
      if (!Object.hasOwn(files, target)) throw new Error(`受管链接指向非受管路径: ${name}`);
    } else if (!info.isFile() || (info.mode & 0o777) !== expected.mode) {
      throw new Error(`受管文件已改变: ${name}`);
    } else if (purpose === "run" && (expected.package || runtimePackage(name))) {
      // 启动时复核当前 Node；替换旧版和复核已检查过的候选副本只核对完整性。
      await inspectManifest(file, name, info.size, "package", expected.hash);
    } else if (await fileSha256(file) !== expected.hash) {
      throw new Error(`受管文件已改变: ${name}`);
    }
  }
}

/** 校验清单及其全部受管内容，不检查现场配置和未知文件。 */
export async function verifyInstallation(directory: string): Promise<InstallationIdentity> {
  directory = path.resolve(directory);
  if (!(await lstat(directory)).isDirectory()) throw new Error("安装目标必须是目录且不能是链接");
  const manifest = await readManifest(directory);
  await checkManaged(directory, manifest.files, "run");
  return manifest.identity;
}

async function targetInfo(file: string) {
  try { return await lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
}

/** 仅回收调用方拥有的私有目录。不进入符号链接。 */
export async function discardDeliveryDirectory(directory: string, context: { cause?: unknown; switched?: boolean } = {}): Promise<void> {
  const options = { recursive: true, force: true };
  try {
    try { await rm(directory, options); }
    catch (error) {
      if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      async function allowRemoval(dir: string): Promise<void> {
        await chmod(dir, 0o700);
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) await allowRemoval(path.join(dir, entry.name));
        }
      }
      await allowRemoval(directory);
      await rm(directory, options);
    }
  } catch (cleanup) {
    const message = `${context.switched ? "安装已切换；" : ""}无法清理安装临时目录: ${directory}`;
    if (context.cause === undefined) throw new Error(message, { cause: cleanup });
    const primary = context.cause instanceof Error ? context.cause.message : "安装失败";
    throw new AggregateError([context.cause, cleanup], `${primary}；${message}`, { cause: context.cause });
  }
}

async function copySiteFiles(directory: string, next: string, files: Manifest["files"]): Promise<void> {
  // 只为现场条目保留父目录。整棵退役目录无需复制或在副本中逐项删除。
  const keep = new Set<string>();
  async function collect(dir: string, prefix = ""): Promise<boolean> {
    let hasSiteFiles = false;
    for (const name of await readdir(dir)) {
      const relative = prefix ? `${prefix}/${name}` : name;
      if (relative === "manifest.json") continue;
      const entry = Object.hasOwn(files, relative) ? files[relative] : undefined;
      if (entry?.type === "directory") {
        if (await collect(path.join(dir, name), relative) || entry.retained) {
          hasSiteFiles = true;
          keep.add(relative);
        }
      } else if (!entry) {
        hasSiteFiles = true;
      }
    }
    return hasSiteFiles;
  }
  await collect(directory);
  await cp(directory, next, {
    recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE,
    filter(source) {
      const name = path.relative(directory, source).split(path.sep).join("/");
      return name !== "manifest.json" && (!Object.hasOwn(files, name) || keep.has(name));
    },
  });
}

/** 调用方停用安装目录、暂停其他写入并保持 stage 稳定；提供 site 时可在私有 stage 写入首次安装设置。 */
export async function installTree(stage: string, directory: string, identity: InstallationIdentity, upgrade: boolean,
  site?: SiteOptions, requirements = deliveryTarget(), inputs?: ProjectInputs): Promise<void> {
  const target = readTarget(requirements, "安装");
  checkIdentity(identity);
  stage = path.resolve(stage);
  directory = path.resolve(directory);
  const parent = path.dirname(directory);
  if (directory === parent || inside(directory, stage) || inside(stage, directory)) throw new Error("安装目录与 stage 不能重叠或为根目录");
  if (!(await lstat(stage)).isDirectory()) throw new Error("stage 必须是普通目录");
  stage = await realpath(stage);
  directory = path.join(await realpath(parent), path.basename(directory));
  if (inside(directory, stage) || inside(stage, directory)) throw new Error("安装目录与 stage 不能重叠");
  if ((await stat(stage)).dev !== (await stat(path.dirname(directory))).dev) throw new Error("stage 必须与安装目录同盘");
  const lock = `${directory}.jr-upgrade`;
  try { await mkdir(lock, { mode: 0o700 }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`安装事务已存在: ${lock}；确认没有运行中的安装，检查其中 previous 后人工恢复`);
    throw error;
  }
  const next = path.join(lock, "next");
  const previous = path.join(lock, "previous");
  let state: "preparing" | "previous-moved" | "switched" = "preparing";
  let failure: unknown;
  try {
    const present = await targetInfo(directory);
    let old: Manifest | undefined;
    if (present) {
      if (!present.isDirectory()) throw new Error("安装目标必须是目录且不能是链接");
      if (upgrade) {
        old = await readManifest(directory);
        if (old.identity.kind !== identity.kind || old.identity.name !== identity.name) throw new Error("升级目标身份不匹配");
        await checkManaged(directory, old.files, "integrity");
      } else if ((await readdir(directory)).length !== 0) throw new Error("首装目标目录必须为空");
    } else if (upgrade) throw new Error("升级目标不存在");
    if (site && identity.kind === "app") await prepareSite(stage, directory, upgrade, site);
    const files = await inspect(stage, !upgrade && identity.kind === "app", inputs);
    if (old) {
      await copySiteFiles(directory, next, old.files);
      // inspect 的顺序保证先检查父目录，不能通过现场链接探查子路径。
      for (const [name, entry] of Object.entries(files)) {
        const info = await targetInfo(path.join(next, name));
        if (!info) continue;
        if (entry.type !== "directory" || !info.isDirectory()) throw new Error(`新制品与现场文件冲突: ${name}`);
        const former = Object.hasOwn(old.files, name) ? old.files[name] : undefined;
        if (former?.type !== "directory" || former.retained) entry.retained = true;
      }
    } else await mkdir(next);
    // 不跟随链接合并目录；前面的冲突检查阻止覆盖现场文件。
    await cp(stage, next, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    const manifest: Manifest = { ...target, identity, files };
    await writeFile(path.join(next, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    await checkManaged(next, files, "integrity");
    if (old) await checkManaged(directory, old.files, "integrity");
    else if (present && (await readdir(directory)).length !== 0) throw new Error("首装目标目录必须为空");
    if (present) { await rename(directory, previous); state = "previous-moved"; }
    try { await rename(next, directory); } catch (cause) {
      if (state === "previous-moved") {
        try {
          await rename(previous, directory);
          state = "preparing";
        } catch (rollback) {
          throw new AggregateError([cause, rollback], `安装切换失败且无法回滚；旧版保留在 ${previous}`, { cause });
        }
      }
      throw new Error(`安装切换失败: ${directory}${present ? "；已恢复原目录" : ""}`, { cause });
    }
    state = "switched";
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (state !== "previous-moved") await discardDeliveryDirectory(lock, { cause: failure, switched: state === "switched" });
  }
}
