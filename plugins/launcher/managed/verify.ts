import { hash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { object } from "@just-run/contracts/values";
import { checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { satisfies, valid } from "semver";
import { fingerprint, type Host } from "./model.ts";

export const consumerManifest = JSON.stringify({ private: true, dependencies: { "just-run": "file:host.tgz" } }) + "\n";
export const workspace = "packages: ['.']\nignoreScripts: true\nignorePnpmfile: true\n";

export function sourceName(source: string) {
  if (source.startsWith("file:")) {
    const file = source.slice(5);
    if (isAbsolute(file) && !/[\0\r\n]/.test(file)) return "file:" + resolve(file);
  } else if (/^https:\/\/[^/@?#\s\\]+\/[^?#\s\\]+$/.test(source) && URL.canParse(source)
    || /^[\w.-]+(?::[\w.-]+)?$/.test(source)) return source;
  throw new Error("--source 需要 file: 绝对路径、公开来源标识或不含凭据及查询的 HTTPS 地址");
}

export function hostPackage(bytes: Buffer) {
  let pkg: unknown;
  try { pkg = JSON.parse(bytes.toString("utf8")); }
  catch { throw new Error("package.json：需要有效的宿主包清单"); }
  if (!object(pkg) || pkg.name !== "just-run" || typeof pkg.version !== "string" || valid(pkg.version) !== pkg.version) {
    throw new Error("package.json：需要包名 just-run 和精确版本");
  }
  if (pkg.type !== "module" || !object(pkg.bin) || pkg.bin.jr !== "bin/jr.js" || pkg.bin["global-jr"] !== "bin/global-jr.js") {
    throw new Error("package.json：需要普通 JR 模块包及 bin/jr.js 和 bin/global-jr.js 双入口");
  }
  if (!object(pkg.engines) || typeof pkg.engines.node !== "string" || !pkg.engines.node.trim()
    || !satisfies(process.versions.node, pkg.engines.node)) {
    throw new Error("package.json engines.node：缺少要求或不支持当前 Node.js " + process.versions.node);
  }
  return { version: pkg.version, pkg };
}

export function staticDigest(pkg: Buffer, manifest: Buffer, jr: Buffer, global: Buffer) {
  return fingerprint([pkg, manifest, jr, global].map(bytes => hash("sha256", bytes)));
}

export function hostId({ source, version, integrity, lock, digest }: Omit<Host, "id" | "root" | "bins">) {
  return fingerprint({ source, version, integrity, lock, digest });
}

async function contents(file: string) {
  const info = await regularFile(file);
  if (!info) throw new Error(file + "：缺少安装文件");
  if (info.nlink !== 1n) throw new Error(file + "：安装文件不能与外部共享硬链接");
  return readFile(file);
}

export async function verifyArchive(directory: string, integrity: string) {
  const file = join(directory, "host.tgz");
  if ("sha512-" + hash("sha512", await contents(file), "base64") !== integrity) {
    throw new Error(file + "：留存原包完整性不符，请重新准备");
  }
}

// 不信任记录里的入口路径。只允许 pnpm 的顶层包链接，实际根与两个 bin 都须在本次安装内。
export async function installation(directory: string, source: string, integrity: string): Promise<Host> {
  if (!/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(integrity)) throw new Error("宿主原包 integrity 无效");
  if (await realpath(directory) !== directory) throw new Error(directory + "：安装目录被重定向");
  const modules = join(directory, "node_modules");
  await checkDirectory(modules, directory);
  const root = await realpath(join(modules, "just-run"));
  if (!relativeWithin(modules, root)) throw new Error(root + "：宿主安装根越界");
  await checkDirectory(join(root, "bin"), root);
  const bins = { jr: join(root, "bin/jr.js"), "global-jr": join(root, "bin/global-jr.js") };
  const [pkg, manifest, jr, global, declaration, config, frozen] = await Promise.all([
    contents(join(root, "package.json")), contents(join(root, "jr.yaml")), contents(bins.jr), contents(bins["global-jr"]),
    contents(join(directory, "package.json")), contents(join(directory, "pnpm-workspace.yaml")),
    contents(join(directory, "pnpm-lock.yaml")),
  ]);
  if (declaration.toString() !== consumerManifest || config.toString() !== workspace) {
    throw new Error(directory + "：宿主消费声明或工作区配置与准备时不符");
  }
  const { version } = hostPackage(pkg);
  const digest = staticDigest(pkg, manifest, jr, global);
  const lock = hash("sha256", frozen);
  const evidence = { source: sourceName(source), integrity, version, lock, digest };
  return { id: hostId(evidence), ...evidence, root, bins };
}

// 启动只重读命中安装的静态材料，不依赖原包、pnpm、tar 或管理写入模块。
export async function verifyHost(dir: string, host: Host): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(host.id) || !isAbsolute(host.root) || hostId(host) !== host.id) {
    throw new Error("宿主身份或安装根不符，请用 jr-admin 核对并重新准备");
  }
  const directory = join(dir, "hosts", host.id);
  if (!relativeWithin(join(directory, "node_modules"), host.root)) {
    throw new Error("宿主安装根越界，请用 jr-admin 核对并重新准备");
  }
  try {
    const actual = await installation(directory, host.source, host.integrity);
    if (!isDeepStrictEqual(actual, host)) {
      throw new Error(directory + "：安装身份、冻结锁、宿主清单或双入口路径及摘要不符");
    }
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "无法复核安装";
    throw new Error(detail + "，请用 jr-admin 核对并重新准备", { cause });
  }
}

export async function candidate(dir: string, id: string): Promise<Host> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("需要 jr-admin prepare 返回的候选身份");
  const base = await realpath(dir);
  const directory = join(base, "hosts", id);
  await checkDirectory(directory, base);
  const file = join(directory, "host.json");
  const bytes = await contents(file);
  let record: unknown;
  try { record = JSON.parse(bytes.toString("utf8")); }
  catch { throw new Error(file + "：候选记录损坏，请重新准备"); }
  if (!object(record) || typeof record.source !== "string" || typeof record.integrity !== "string") {
    throw new Error(file + "：缺少候选来源或原包摘要");
  }
  const host = await installation(directory, record.source, record.integrity);
  if (host.id !== id || !isDeepStrictEqual(host, record)) throw new Error(file + "：候选身份或安装摘要不符，请重新准备");
  await verifyArchive(directory, host.integrity);
  return host;
}
