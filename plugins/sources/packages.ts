import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { absent, regularFile } from "@just-run/paths";
import { readJson } from "@just-run/dsl/document";
import { text, object } from "@just-run/contracts/values";
import { packageName } from "./package-name.ts";

// JSON 指数可能溢出。在 JR 或 pnpm 改写清单前拒绝，避免无关字段被写成 null。
function checkPackageNumbers(manifest: Record<string, unknown>, file: string) {
  const pending: (Record<string, unknown> | unknown[])[] = [manifest];
  while (pending.length) {
    const group = pending.pop()!;
    for (const value of Array.isArray(group) ? group : Object.values(group)) {
      if (Array.isArray(value) || object(value)) pending.push(value);
      else if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error(file + "：不能写入非有限数");
      }
    }
  }
}

export function packageManifestText(manifest: Record<string, unknown>, directory: string) {
  const file = join(directory, "package.json");
  checkPackageNumbers(manifest, file);
  // 只写改过的 JSON 树，不让逐层缩进放大深层元数据。
  try { return JSON.stringify(manifest) + "\n"; }
  catch (cause) {
    if (!(cause instanceof Error)) throw cause;
    throw new Error(file + "：无法序列化包清单：" + cause.message, { cause });
  }
}

export async function packageDependencies(directory: string): Promise<Map<string, string>> {
  const file = join(directory, "package.json");
  const result = new Map<string, string>();
  if (!await regularFile(file)) return result;
  const doc = await readJson(file);
  if (!object(doc)) throw new Error(file + "：需要包清单对象");
  checkPackageNumbers(doc, file);
  for (const key of ["peerDependencies", "devDependencies", "dependencies", "optionalDependencies"]) {
    const group = doc[key];
    if (group === undefined) continue;
    const at = file + " " + key;
    if (!object(group)) throw new Error(at + "：需要对象");
    for (const [name, value] of Object.entries(group)) {
      result.set(packageName(name, at), text(value, at + "." + name));
    }
  }
  return result;
}

// 同一次打包可复用各声明目录的依赖表；实际链接和包身份仍逐个检查。
export type PackageTables = Map<string, ReadonlyMap<string, string>>;

function brokenLink(path: string) {
  return new Error(path + "：依赖链接已失效，请检查源码目录并运行 global-jr install --in .");
}

function packageNotInstalled(consumerManifest: string, name: string) {
  return new Error(dirname(resolve(consumerManifest)) + "：直接依赖 " + name + " 未安装，请在此目录运行 global-jr install --in .");
}

// 不走包的 main 或 exports：纯清单包可以没有 JS 入口，也不必导出 package.json。
async function findPackage(consumerManifest: string, name: string, usage: "node" | "binding", tables?: PackageTables) {
  packageName(name, consumerManifest + " package");
  const base = await realpath(dirname(resolve(consumerManifest)));
  let dependencies = tables?.get(base);
  if (!dependencies) {
    dependencies = await packageDependencies(base);
    tables?.set(base, dependencies);
  }
  if (!dependencies.has(name)) throw new Error(join(base, "package.json") + "：未声明直接依赖 " + name);

  // 普通 Node 导入（含 peer）可用同级包。JR 动作只认提供方自身安装的依赖，
  // 以及 pnpm 的 .pnpm/<单元>/node_modules 内为该提供方准备的同级链接。
  const parent = dirname(base);
  const modules = basename(parent).startsWith("@") ? dirname(parent) : parent;
  const locations = [join(base, "node_modules")];
  if (basename(modules) === "node_modules" && (usage === "node" || basename(dirname(dirname(modules))) === ".pnpm")) {
    locations.push(modules);
  }
  for (const location of locations) {
    const path = join(location, name);
    if (!await lstat(path).catch(absent)) {
      // ENOENT 也可能来自上级断链，不能把损坏的依赖目录当成缺包。
      const containing = dirname(path);
      for (const directory of containing === location ? [location] : [location, containing]) {
        const info = await lstat(directory).catch(absent);
        if (info?.isSymbolicLink() && !await realpath(directory).catch(absent)) throw brokenLink(directory);
        if (info && !info.isDirectory() && !info.isSymbolicLink()) throw new Error(directory + "：需要依赖目录");
      }
      continue;
    }
    const root = await realpath(path).catch(absent);
    if (!root) throw brokenLink(path);
    const file = join(root, "package.json");
    if (!await regularFile(file)) throw new Error(file + "：直接依赖 " + name + " 缺少包清单");
    const pkg = await readJson(file);
    if (!object(pkg) || pkg.name !== name) throw new Error(file + "：包名与直接依赖 " + name + " 不符");
    return { root, packageVersion: typeof pkg.version === "string" ? pkg.version : undefined };
  }
  return undefined;
}

export async function resolvePackage(consumerManifest: string, name: string, tables?: PackageTables) {
  const found = await findPackage(consumerManifest, name, "node", tables);
  if (!found) throw packageNotInstalled(consumerManifest, name);
  return found;
}

export async function findPackageManifest(consumerManifest: string, name: string, tables?: PackageTables) {
  const found = await findPackage(consumerManifest, name, "binding", tables);
  if (!found) return undefined;
  const { root, packageVersion } = found;
  const file = join(root, "jr.yaml");
  if (!await regularFile(file)) throw new Error(file + "：直接依赖 " + name + " 没有 JR 项目清单");
  return { file, packageVersion };
}

export async function resolvePackageManifest(consumerManifest: string, name: string, tables?: PackageTables) {
  const found = await findPackageManifest(consumerManifest, name, tables);
  if (!found) throw packageNotInstalled(consumerManifest, name);
  return found;
}
