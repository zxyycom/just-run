import { hash } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, readlink, realpath, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { isDeviceName } from "@just-run/paths";
import { isStringArray, object } from "@just-run/contracts/values";
import { deliveryTarget, portableFile, readTarget, type ProjectInputs, type Target } from "./targets.ts";

export type Identity = { kind: "jr" | "app"; name: string; version: string };
export type Delivery = { identity: Identity; target: Target; inputs?: ProjectInputs };
type ArchiveOptions = { portable?: boolean; inputs?: ProjectInputs };
type Entry = { path: string; mode: number } & (
  { type: "dir" } | { type: "file"; data: string; sha256: string } | { type: "link"; data: string }
);
type Payload = Target & { identity: Identity; entries: Entry[]; inputs?: { manifests: string[]; packages: string[] } };
// 编译后附在独立安装入口末尾，不根据主命令的版本猜测随包读端能力。
export const installerMarker = "\n// JR-DELIVERY-PROJECT-INPUTS-2\n";
const marker = Buffer.from("Ci8qIEpSLURFTElWRVJZLUFSQ0hJVkUtMQo=", "base64").toString("utf8");
const digest = (bytes: Buffer) => hash("sha256", bytes);
export function deliveryPathKey(path: string): string {
  return path.toLowerCase();
}
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
function safeSegment(part: string): boolean {
  return !!part && !/[<>:"\\|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part) && !isDeviceName(part);
}
export function deliveryPath(path: unknown): path is string {
  return typeof path === "string" && path.split("/").every(safeSegment)
    && !["manifest.json", "settings", "data"].includes(deliveryPathKey(path.split("/")[0]));
}
export function deliveryLink(root: string, link: string, target: unknown): target is string {
  return typeof target === "string" && !!target && target.split("/").every(part =>
    part === "" || part === "." || part === ".." || safeSegment(part))
    && !isAbsolute(target) && inside(root, resolve(dirname(link), target));
}
export async function resolveDeliveryLink(root: string, path: string): Promise<string> {
  const actual = await realpath(join(root, path)).catch(() => { throw new Error("交付链接缺失或循环：" + path); });
  const target = relative(root, actual).split(sep).join("/");
  if (!inside(root, actual) || !deliveryPath(target)) throw new Error("交付链接越界或指向非受管路径：" + path);
  return target;
}
function validIdentity(value: unknown): value is Identity {
  return object(value) && (value.kind === "jr" || value.kind === "app") && typeof value.name === "string" && !!value.name.trim()
    && typeof value.version === "string" && !!value.version.trim();
}

function checkRequired(identity: Identity, entries: Map<string, Entry>) {
  const required = identity.kind === "jr" ? ["just-run.min.mjs"]
    : ["start.mjs", "jr/just-run.min.mjs", "project/jr.yaml", "defaults/deployment.json"];
  if (identity.kind === "jr" && identity.name !== "just-run") throw new Error("JR 归档身份不符");
  for (const path of required) {
    const entry = entries.get(deliveryPathKey(path));
    if (!entry || entry.path !== path || entry.type !== "file") throw new Error("归档缺少必需文件：" + path);
  }
}

function checkInputs(inputs: ProjectInputs, identity: Identity, entries: Map<string, Entry>) {
  if (identity.kind !== "app" || !inputs.manifests.has("project/jr.yaml")) throw new Error("归档项目清单缺少应用根");
  function check(path: string, pattern: RegExp) {
    const entry = entries.get(deliveryPathKey(path));
    if (!path.startsWith("project/") || !pattern.test(path) || entry?.type !== "file" || entry.path !== path) {
      throw new Error("归档引用的清单文件无效：" + path);
    }
  }
  for (const path of inputs.manifests) check(path, /\.(?:json|ya?ml)$/i);
  for (const path of inputs.packages) check(path, /\/package\.json$/);
}

function readInputs(value: unknown, identity: Identity, entries: Map<string, Entry>): ProjectInputs | undefined {
  if (value === undefined) return;
  if (!object(value) || !isStringArray(value.manifests) || !isStringArray(value.packages)) throw new Error("归档项目清单路径无效");
  const inputs = { manifests: new Set(value.manifests), packages: new Set(value.packages) };
  checkInputs(inputs, identity, entries);
  return inputs;
}

export async function writeArchive(installer: string, tree: string, output: string, identity: Identity,
  { portable = false, inputs }: ArchiveOptions = {}): Promise<void> {
  if (!validIdentity(identity)) throw new Error("归档身份无效");
  const root = await realpath(tree);
  const entryFile = resolve(installer);
  let installerText: string | undefined;
  const entries = new Map<string, Entry>();
  async function visit(dir: string, prefix: string) {
    const names = (await readdir(dir)).sort();
    // 写端的条目表尚不完整，按同级目录清单判断，不能依赖入表顺序。
    const hasProjectRootPackage = portable && identity.kind === "app" && prefix === "project"
      ? names.some(name => deliveryPathKey(name) === "package.json") : undefined;
    for (const name of names) {
      const path = prefix ? prefix + "/" + name : name;
      if (!deliveryPath(path)) throw new Error("归档路径无效：" + path);
      const key = deliveryPathKey(path);
      if (entries.has(key)) throw new Error("归档路径重复：" + path);
      const file = join(dir, name), info = await lstat(file), mode = info.mode & 0o777;
      if (info.isDirectory()) { entries.set(key, { path, type: "dir", mode }); await visit(file, path); }
      else if (info.isFile()) {
        const bytes = await readFile(file);
        if (file === entryFile) installerText = bytes.toString("utf8");
        portable &&= portableFile(path, bytes, inputs, hasProjectRootPackage);
        entries.set(key, { path, type: "file", mode, data: bytes.toString("base64"), sha256: digest(bytes) });
      } else if (info.isSymbolicLink()) {
        portable = false;
        const target = await readlink(file);
        if (!deliveryLink(root, file, target)) throw new Error("归档链接越界或无效：" + path);
        await resolveDeliveryLink(root, path);
        entries.set(key, { path, type: "link", mode, data: target });
      } else throw new Error("归档不支持特殊文件：" + path);
    }
  }
  await visit(root, "");
  checkRequired(identity, entries);
  const payload: Payload = { ...deliveryTarget(portable), identity, entries: [...entries.values()] };
  if (inputs) {
    checkInputs(inputs, identity, entries);
    payload.inputs = { manifests: [...inputs.manifests], packages: [...inputs.packages] };
  }
  const compressed = gzipSync(Buffer.from(JSON.stringify(payload)));
  const prefix = installerText ?? await readFile(installer, "utf8");
  if (prefix.includes(marker)) throw new Error("安装入口已包含归档");
  await writeFile(output, prefix + marker + digest(compressed) + "\n" + compressed.toString("base64") + "\n*/\n", { flag: "wx" });
}

function readEntry(value: unknown, stage: string): Entry {
  if (!object(value) || !deliveryPath(value.path) || typeof value.mode !== "number" ||
      !Number.isInteger(value.mode) || value.mode < 0 || value.mode > 0o777) throw new Error("归档条目无效");
  const { path, mode, type, data, sha256 } = value;
  if (type === "dir") return { path, mode, type };
  if (type === "link") {
    if (!deliveryLink(stage, join(stage, path), data)) throw new Error("归档链接无效：" + path);
    return { path, mode, type, data };
  }
  if (type === "file") {
    if (typeof data !== "string" || typeof sha256 !== "string") throw new Error("归档文件缺少内容：" + path);
    return { path, mode, type, data, sha256 };
  }
  throw new Error("归档条目类型无效：" + path);
}

/** 将制品展开到调用方独占的空 stage。失败时调用方丢弃 stage。 */
export async function extractDelivery(file: string, stage: string): Promise<Delivery> {
  const bytes = await readFile(file, "utf8");
  const pos = bytes.lastIndexOf(marker);
  if (pos < 0) throw new Error("不是 JR 交付包");
  const match = /^([a-f0-9]{64})\n([A-Za-z0-9+/]*={0,2})\n\*\/\n?$/.exec(bytes.slice(pos + marker.length));
  if (!match) throw new Error("归档格式损坏");
  const compressed = Buffer.from(match[2], "base64");
  if (compressed.toString("base64") !== match[2] || digest(compressed) !== match[1]) throw new Error("归档摘要不符");
  let payload: unknown;
  try { payload = JSON.parse(gunzipSync(compressed).toString("utf8")); }
  catch { throw new Error("归档压缩数据损坏"); }
  if (!object(payload) || !validIdentity(payload.identity) || !Array.isArray(payload.entries)) throw new Error("归档清单无效");
  const target = readTarget(payload, "归档");
  const entries = new Map<string, Entry>();
  const rawEntries: unknown[] = payload.entries;
  for (const value of rawEntries) {
    const entry = readEntry(value, stage);
    if (target.format === 2 && entry.type === "link") throw new Error("通用归档不能包含链接：" + entry.path);
    const key = deliveryPathKey(entry.path);
    if (entries.has(key)) throw new Error("归档路径重复：" + entry.path);
    entries.set(key, entry);
  }
  checkRequired(payload.identity, entries);
  const inputs = readInputs(payload.inputs, payload.identity, entries);
  const hasProjectRootPackage = payload.identity.kind === "app" ? entries.has("project/package.json") : undefined;
  for (const entry of entries.values()) {
    const name = posix.dirname(entry.path);
    if (name === ".") continue;
    const parent = entries.get(deliveryPathKey(name));
    if (parent?.type !== "dir" || parent.path !== name) throw new Error("归档目录缺失或冲突：" + entry.path);
  }
  const root = await realpath(stage);
  if ((await readdir(root)).length) throw new Error("归档需要空暂存目录");
  const directories = [...entries.values()].filter(e => e.type === "dir").sort((a, b) => a.path.length - b.path.length);
  for (const entry of directories) {
    const path = join(root, entry.path);
    await mkdir(path, { mode: 0o700 });
    await chmod(path, 0o700);
  }
  for (const entry of entries.values()) {
    if (entry.type !== "file") continue;
    const path = join(root, entry.path);
    const data = Buffer.from(entry.data, "base64");
    if (data.toString("base64") !== entry.data || digest(data) !== entry.sha256) throw new Error("归档文件摘要不符：" + entry.path);
    if (target.format === 2 && !portableFile(entry.path, data, inputs, hasProjectRootPackage)) {
      throw new Error("通用归档包含受限文件：" + entry.path);
    }
    await writeFile(path, data, { mode: 0o600, flag: "wx" });
    await chmod(path, entry.mode);
  }
  const links = [...entries.values()].filter(e => e.type === "link");
  for (const entry of links) await symlink(entry.data, join(root, entry.path));
  for (const entry of links) await resolveDeliveryLink(root, entry.path);
  for (const entry of directories.reverse()) await chmod(join(root, entry.path), entry.mode);
  return { identity: payload.identity, target, inputs };
}

// 仅展开制品的调用方仍取得原来的身份对象。
export async function extractArchive(file: string, stage: string): Promise<Identity> {
  return (await extractDelivery(file, stage)).identity;
}
