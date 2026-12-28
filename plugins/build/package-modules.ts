import { constants } from "node:fs";
import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { object, type Json } from "@just-run/contracts/values";
import { checkDirectory, regularFile } from "@just-run/paths";
import { moduleTable, selectModules } from "./module-entries.ts";
import { buildLibrary } from "./library.ts";
import type { PackOptions } from "./package.ts";

function checkPath(target: string) {
  if (!target.startsWith("./") || target.includes("\\")
    || /(?:^|\/)(?:\.\.?|node_modules)(?:\/|$)/i.test(target.slice(2))) {
    throw new Error("package.json exports：需要以 ./ 开头的包内路径 " + target);
  }
}

// buildLibrary 按作者清单的导出名找源码。复制素材和执行资源动作前先确认选中的发布入口。
export function selectPackageModules({ author, packed, options }: {
  author: Record<string, Json>; packed: Record<string, Json>; options: PackOptions;
}) {
  const selected = selectModules(packed, options.entries ? options.entries.modules ?? [] : undefined);
  const sources = new Set<string>();
  for (const [key, value] of Object.entries(selected)) {
    if (typeof value !== "string" || !/\.m?ts$/.test(value)) continue;
    checkPath(value);
    sources.add(key);
  }
  if (sources.size) {
    const declared = moduleTable(author);
    for (const key of sources) if (declared[key] !== selected[key]) {
      throw new Error("package.json publishConfig：请让 TypeScript 发布入口与作者入口指向同一源码 " + key);
    }
  } else if (options.tsconfig !== undefined) {
    throw new Error("tsconfig：请先选择 TypeScript 模块入口");
  }
  return { selected, sources };
}

type Staging = ReturnType<typeof selectPackageModules> & {
  directory: string;
  root: string;
  stage: string;
  packed: Record<string, Json>;
  inline?: (source: string) => Promise<string>;
  options: PackOptions;
  included: (root: string, path: string) => Promise<string>;
};

// 在交付目录内追加从源码入口生成的模块与类型，保留 pnpm 改写的依赖和试版号。
export async function stageModules({ directory, root, stage, sources, selected, packed, options, included, inline }: Staging) {
  async function original(target: Json): Promise<Json> {
    if (target === null) return null;
    if (Array.isArray(target)) {
      for (const [index, child] of target.entries()) target[index] = await original(child);
      return target;
    }
    if (object(target)) {
      for (const [key, child] of Object.entries(target)) target[key] = await original(child);
      return target;
    }
    if (typeof target !== "string") throw new Error("package.json exports：需要包内路径或加载条件");
    checkPath(target);
    if (target.includes("*")) {
      if (inline) throw new Error("package.json exports：通配入口不能确认依赖内联 " + target);
      return target;
    }
    const source = await included(root, target);
    if (!inline || !/\.[cm]?js$/.test(target)) return target;
    const path = await inline(source);
    return "./" + relative(root, path).split(sep).join("/");
  }

  for (const [key, value] of Object.entries(selected)) {
    if (!sources.has(key)) selected[key] = await original(value);
  }
  if (Object.hasOwn(selected, ".") && !sources.has(".")) {
    for (const field of [packed.types, packed.typings]) if (typeof field === "string") await included(root, field);
  }
  let built;
  if (sources.size) {
    const out = join(stage, "library");
    built = await buildLibrary({ directory, out, entries: [...sources], packages: options.packages, tsconfig: options.tsconfig });
    // 只合入生成的入口和文件，不用库清单覆盖交付清单。
    delete packed.devDependencies;
    for (const key of sources) selected[key] = built.exports[key];
    if (sources.has(".")) {
      packed.main = built.exports["."].import;
      packed.types = built.exports["."].types;
      delete packed.typings;
    }
    for (const item of await readdir(out, { recursive: true, withFileTypes: true })) {
      if (!item.isFile()) continue;
      const source = join(item.parentPath, item.name);
      const path = relative(out, source);
      if (path === "package.json") continue;
      const target = join(root, path);
      await checkDirectory(dirname(target), root);
      // 资源映射或 pnpm 可能已带上同一份声明；以最终交付的字节为准。
      if (path.startsWith("types" + sep) && /\.d\.[cm]?ts$/i.test(path) && await regularFile(target)) {
        if (!(await readFile(target)).equals(await readFile(source))) throw new Error(path + "：库声明与包内文件冲突");
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target, constants.COPYFILE_EXCL);
    }
  }

  if (built || options.entries || inline) {
    // 保留通配入口的例外，否则更具体的私有子路径会重新落入通配范围。
    if (Object.keys(selected).some(key => key.includes("*"))) {
      for (const key of Object.keys(moduleTable(packed))) if (key !== "." && !Object.hasOwn(selected, key)) selected[key] = null;
    }
    // 即使没有模块也写空 exports，阻止 Node 回退到 index.js。
    packed.exports = selected;
    if (!Object.hasOwn(selected, ".")) {
      delete packed.main;
      delete packed.types;
      delete packed.typings;
    }
    if (inline && !sources.has(".")) delete packed.main;
    delete packed.module;
    delete packed.typesVersions;
  }
  return built;
}
