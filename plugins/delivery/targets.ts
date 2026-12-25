import { isUtf8 } from "node:buffer";
import { satisfies } from "semver";
import { isStringArray, object } from "../../packages/runtime/core/model.ts";
import { parseRequest } from "../dsl/request.ts";

const platform = process.platform + "-" + process.arch;
const node = "24.18.0";
export type Target = { format: 1 | 2; platform: string; node: string };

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
    && !pkg.gypfile && !pkg.requiresBuild;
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

// 归档和在线安装直接检查已读取的交付内容。声明只能补充动态行为，不能覆盖已知限制。
export function portableFile(path: string, bytes: Buffer): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (!/\.(?:[cm]?[jt]s|json|ya?ml|md|txt|toml|py|rs|lock|typed)$/.test(name)) return false;
  const magic = bytes.subarray(0, 4).toString("hex");
  if (magic.startsWith("4d5a") || magic === "7f454c46" || bytes.includes(0) || !isUtf8(bytes)) return false;
  const release = name === "release.json" && ("/" + path).includes("/.jr-releases/");
  if (!release && !["package.json", "pnpm-lock.yaml", "jr.yaml"].includes(name)) return true;
  try {
    const text = bytes.toString("utf8");
    if (name === "package.json") return unrestricted(parseRequest(text, "json"));
    if (release) {
      const record = parseRequest(text, "json");
      return object(record) && record.platform === "default";
    }
    const doc = parseRequest(text, "yaml");
    if (!object(doc)) return false;
    if (name === "jr.yaml") return doc.deliveryPortable === undefined || doc.deliveryPortable === true;
    return object(doc.packages) && Object.values(doc.packages).every(unrestricted)
      && (doc.snapshots === undefined || object(doc.snapshots) && Object.values(doc.snapshots).every(unrestricted));
  } catch { return false; }
}
