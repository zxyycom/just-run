import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { regularFile } from "./artifact-store.ts";
import { readDocument, text } from "./config.ts";
import { packageName } from "./install-release.ts";
import { absent } from "./install-sources.ts";
import { object } from "./model.ts";

export async function packageDependencies(directory: string): Promise<Map<string, string>> {
  const file = join(directory, "package.json");
  const result = new Map<string, string>();
  if (!await regularFile(file)) return result;
  const doc = await readDocument(file);
  if (!object(doc)) throw new Error(file + "：需要包清单对象");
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

// 不走包的 main 或 exports：纯清单包可以没有 JS 入口，也不必导出 package.json。
export async function resolvePackage(projectFile: string, name: string, tables?: PackageTables) {
  packageName(name, projectFile + " package");
  const base = await realpath(dirname(resolve(projectFile)));
  let dependencies = tables?.get(base);
  if (!dependencies) {
    dependencies = await packageDependencies(base);
    tables?.set(base, dependencies);
  }
  if (!dependencies.has(name)) throw new Error(join(base, "package.json") + "：未声明直接依赖 " + name);

  // 工作区成员和 link: 依赖优先使用各自目录的链接。pnpm 虚拟仓把依赖放在包的同级；
  // 不能继续向任意祖先或 NODE_PATH 回退，否则缺件时可能选中另一使用方的版本。
  const parent = dirname(base);
  const modules = basename(parent).startsWith("@") ? dirname(parent) : parent;
  const paths = [join(base, "node_modules", name)];
  if (basename(modules) === "node_modules") paths.push(join(modules, name));
  for (const path of paths) {
    if (!await lstat(path).catch(absent)) continue;
    const root = await realpath(path).catch(absent);
    if (!root) throw new Error(path + "：依赖链接已失效，请检查源码目录并运行 global-jr install --project .");
    const file = join(root, "package.json");
    if (!await regularFile(file)) throw new Error(file + "：直接依赖 " + name + " 缺少包清单");
    const pkg = await readDocument(file);
    if (!object(pkg) || pkg.name !== name) throw new Error(file + "：包名与直接依赖 " + name + " 不符");
    return { root, packageVersion: typeof pkg.version === "string" ? pkg.version : undefined };
  }
  throw new Error(base + "：直接依赖 " + name + " 未安装，请在此目录运行 global-jr install --project .");
}

export async function resolvePackageProject(projectFile: string, name: string, tables?: PackageTables) {
  const { root, packageVersion } = await resolvePackage(projectFile, name, tables);
  const file = join(root, "jr.yaml");
  if (!await regularFile(file)) throw new Error(file + "：直接依赖 " + name + " 没有 JR 项目清单");
  return { file, packageVersion };
}
