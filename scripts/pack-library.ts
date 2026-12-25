import { resolve } from "node:path";
import { artifact } from "../plugins/build/artifact.ts";

export async function packLibrary(project: string, directory?: string) {
  const result = await artifact({
    target: "pack", project: resolve(project), out: directory === undefined ? undefined : resolve(directory),
    tsconfig: "./tsconfig.build.json",
  });
  if (result.target !== "pack") throw new Error("Node 库打包未返回压缩包");
  return result.file;
}

if (import.meta.main) {
  const [project, directory, ...extra] = process.argv.slice(2);
  if (!project || project.startsWith("-") || directory?.startsWith("-") || extra.length) {
    throw new Error("用法：pack-library <项目目录> [输出目录]");
  }
  console.log(await packLibrary(project, directory));
}
