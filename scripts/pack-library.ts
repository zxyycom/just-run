import { join, resolve } from "node:path";
import { object } from "@just-run/contracts/values";
import { readDocument } from "@just-run/dsl/document";
import { artifact } from "@just-run/build/artifact";

// 本仓作者选择把本地链接编入交付库；普通版本依赖仍由消费方安装。
export async function libraryOptions(directory: string) {
  const packages: Record<string, "inline"> = {};
  const manifest = await readDocument(join(directory, "package.json"));
  if (!object(manifest)) throw new Error("需要有效的 package.json：" + directory);
  for (const deps of [manifest.dependencies, manifest.optionalDependencies]) {
    if (!object(deps)) continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec === "string" && spec.startsWith("link:")) packages[name] = "inline";
    }
  }
  return { directory, packages, tsconfig: "./tsconfig.build.json" };
}

export async function packLibrary(directory: string, out?: string) {
  const result = await artifact({
    target: "pack", ...await libraryOptions(resolve(directory)), out: out === undefined ? undefined : resolve(out),
  });
  if (result.target !== "pack") throw new Error("Node 库打包未返回压缩包");
  return result.file;
}

if (import.meta.main) {
  const [directory, out, ...extra] = process.argv.slice(2);
  if (!directory || directory.startsWith("-") || out?.startsWith("-") || extra.length) {
    throw new Error("用法：pack-library <项目目录> [输出目录]");
  }
  console.log(await packLibrary(directory, out));
}
