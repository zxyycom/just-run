import { isUtf8 } from "node:buffer";
import { satisfies } from "semver";
import { isStringArray, object } from "@just-run/contracts/values";
import { parseJson, parseRequest } from "@just-run/dsl/document";
import { parseYamlDocument } from "@just-run/dsl/yaml";
import { exactVersion } from "@just-run/sources/release";

const platform = process.platform + "-" + process.arch;
const node = "24.18.0";
export type Target = { format: 1 | 2; platform: string; node: string };
// 收集器已展开的项目清单、已分析的本地模块所依赖的包边界。均相对安装根。
export type ProjectInputs = { manifests: Set<string>; packages: Set<string> };

export function deliveryTarget(portable = false): Target {
  return { format: portable ? 2 : 1, platform: portable ? "any" : platform, node };
}

export function checkDeliveryNode(): void {
  if (!satisfies(process.versions.node, ">=" + node)) throw new Error("交付安装需要 Node.js >=" + node);
}

// 旧格式的 any 不是通配符。归档和受管目录只接收各自格式约定的组合。
export function readTarget(value: Record<string, unknown>, source: string): Target {
  if (value.format !== 1 && value.format !== 2) throw new Error(source + "格式无效");
  const target = deliveryTarget(value.format === 2);
  if (value.platform !== target.platform) {
    if (value.format === 2 || typeof value.platform !== "string") throw new Error(source + "平台要求无效");
    throw new Error(source + "平台不匹配：需要 " + value.platform + "，当前 " + platform);
  }
  if (value.node !== node) throw new Error(source + " Node.js 版本要求无效");
  checkDeliveryNode();
  return target;
}

function unrestricted(pkg: unknown): boolean {
  return object(pkg) && !["os", "cpu", "libc"].some(key => Object.hasOwn(pkg, key))
    && (pkg.gypfile === undefined || pkg.gypfile === false)
    && (pkg.requiresBuild === undefined || pkg.requiresBuild === false);
}

// 锁可能包含没有安装的可选实现。只用实际交付的运行包判断当前机器能否运行。
export function checkPackageTarget(pkg: unknown, path: string) {
  if (!object(pkg)) throw new Error(path + "：需要包清单对象");
  if (pkg.engines !== undefined && !object(pkg.engines)) throw new Error(path + "：engines 需要对象");
  const range = pkg.engines?.node;
  if (range !== undefined && (typeof range !== "string" || !satisfies(process.versions.node, range))) {
    throw new Error(path + "：engines.node 与当前 Node.js " + process.versions.node + " 不匹配");
  }
  for (const [key, current] of [["os", process.platform], ["cpu", process.arch]] as const) {
    const raw = pkg[key];
    if (raw === undefined) continue;
    const list = typeof raw === "string" ? [raw] : raw;
    if (!isStringArray(list)) throw new Error(path + "：" + key + " 需要字符串或字符串数组");
    const positive = list.some(value => !value.startsWith("!"));
    if (list.includes("!" + current) || (positive && !list.includes(current) && !list.includes("any"))) {
      throw new Error(path + "：" + key + " 与当前平台 " + current + " 不匹配");
    }
  }
}

// 固定运行布局不依赖打包方传来的路径集，额外的包边界只能增加检查。
export function runtimePackage(path: string, inputs?: ProjectInputs): boolean {
  if (inputs?.packages.has(path)) return true;
  return /^(?:(?:jr|project)\/)?package\.json$/.test(path) || /^(?:jr\/)?packages\/[^/]+\/package\.json$/.test(path)
    || /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/@.][^/]*\/package\.json$/.test(path);
}

const snapshot = /^project\/\.jr-releases\/[^/]+\/(?:\.dependencies\/[^/]+\/)*[^/]+$/;

export function projectManifest(path: string, inputs?: ProjectInputs): boolean {
  return path === "project/jr.yaml" || inputs?.manifests.has(path) === true
    || path.endsWith("/jr.yaml") && snapshot.test(path);
}

// 扩展名只决定 JR 清单的编码格式。包、快照和生产锁不使用请求文档的预算。
export function parseDeliveryDocument(path: string, bytes: Buffer, kind: "project" | "json" | "lock") {
  if (!isUtf8(bytes)) throw new Error(path + "：需要 UTF-8 文本");
  const text = bytes.toString("utf8");
  let doc: unknown;
  try {
    if (kind === "project") doc = parseRequest(text, /\.json$/i.test(path) ? "json" : "yaml");
    else doc = kind === "lock" ? parseYamlDocument(text) : parseJson(text);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message.split("\n")[0] : "格式错误";
    throw new Error(path + "：无法解析清单：" + reason, { cause });
  }
  if (!object(doc)) throw new Error(path + "：需要清单对象");
  return doc;
}

type ProjectLock = Record<string, unknown> & { importers: { ".": Record<string, unknown> } };

export function isProjectLock(lock: Record<string, unknown>): lock is ProjectLock {
  return lock.lockfileVersion === "9.0" && object(lock.importers)
    && object(lock.importers["."]) && Object.keys(lock.importers).length === 1;
}

function portableRelease(doc: Record<string, unknown>) {
  if (doc.platform !== "default" || typeof doc.name !== "string" || !doc.name.trim()
    || !exactVersion(doc.version) || !object(doc.files)) return false;
  const digests = Object.values(doc.files);
  return digests.length > 0 && digests.every(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
}

function portableLock(doc: Record<string, unknown>) {
  if (!isProjectLock(doc) || doc.patchedDependencies !== undefined) return false;
  const { packages, snapshots } = doc;
  return object(packages) && Object.values(packages).every(unrestricted)
    && (snapshots === undefined || object(snapshots) && Object.values(snapshots).every(unrestricted));
}

// 归档和发行源共用已读字节。Node 将 .node 作为原生模块加载；普通文本的扩展名不表明平台。
export function portableFile(path: string, bytes: Buffer, inputs?: ProjectInputs, hasProjectRootPackage?: boolean): boolean {
  if (/\.node$/i.test(path)) return false;
  const magic = bytes.subarray(0, 4).toString("hex");
  if (magic.startsWith("4d5a") || magic === "7f454c46" || bytes.includes(0)) return false;
  const pkg = runtimePackage(path, inputs);
  const manifest = projectManifest(path, inputs);
  const release = path.endsWith("/release.json") && snapshot.test(path);
  // 只有应用根明确没有 package.json 时才是锁样本；仅有清单路径集不能证明这一点。
  const lock = path === "pnpm-lock.yaml" || path === "jr/pnpm-lock.yaml"
    || path === "project/pnpm-lock.yaml" && hasProjectRootPackage !== false;
  if (!pkg && !release && !manifest && !lock) return isUtf8(bytes);
  try {
    // 同一文件只解析一次。兼作 JR 清单时要受文档限制，其他角色的字段检查仍然有效。
    const doc = parseDeliveryDocument(path, bytes, manifest ? "project" : lock ? "lock" : "json");
    if (pkg && !unrestricted(doc)) return false;
    if (manifest && doc.deliveryPortable !== undefined && doc.deliveryPortable !== true) return false;
    if (release && !portableRelease(doc)) return false;
    return !lock || portableLock(doc);
  } catch { return false; }
}
