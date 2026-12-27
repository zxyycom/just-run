import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkDirectory, regularFile } from "@just-run/paths";

export async function syncMediaPython(root: string) {
  async function readAdapter(path: string) {
    const file = join(root, path);
    await checkDirectory(dirname(file), root);
    const info = await regularFile(file);
    if (!info) throw new Error(file + "：缺少适配器文件");
    if (info.nlink !== 1n) throw new Error(file + "：适配器不能是硬链接");
    return readFile(file);
  }

  const source = await readAdapter("plugins/native-process/python.mjs");
  const changed: string[] = [];
  for (const kit of ["audio-kit", "image-kit", "plot-kit", "video-kit"]) {
    const path = `plugins/extensions/${kit}/python.mjs`;
    if (!(await readAdapter(path)).equals(source)) changed.push(path);
  }
  // 先读完所有副本，避免遇到异常路径时已经覆盖了其他文件。
  for (const path of changed) await writeFile(join(root, path), source);
  return changed;
}

if (import.meta.main) {
  for (const path of await syncMediaPython(dirname(import.meta.dirname))) console.log(path);
}
