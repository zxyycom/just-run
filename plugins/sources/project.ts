import { lstat, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { absent } from "@just-run/paths";
import { sameLocation } from "@just-run/paths/location";

export function home() {
  return resolve(process.env.JR_HOME || join(homedir(), ".jr"));
}

// 启动前只定位，不读取清单内容，也不加载解析器。
export async function findManifest(start = process.cwd()): Promise<string | undefined> {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const file = join(dir, "jr.yaml");
    const info = await stat(file).catch(absent);
    if (info?.isFile()) return file;
    if (dirname(dir) === dir) return;
  }
}

// 新项目和 JR_HOME 都可能尚未创建。只有确实缺失的路径段可补回；失效链接必须报错。
async function realDirectory(path: string) {
  let parent = path;
  while (!await lstat(parent).catch(absent)) {
    const next = dirname(parent);
    if (next === parent) throw new Error(path + "：找不到已有目录");
    parent = next;
  }
  const root = await realpath(parent);
  const info = await stat(root, { bigint: true });
  if (!info.isDirectory()) throw new Error(parent + "：需要目录");
  const rest = relative(parent, path);
  return { path: resolve(root, rest), dev: info.dev, ino: info.ino, rest: process.platform === "win32" ? rest.toLowerCase() : rest };
}

// 真实目录是本地引用的基准；不同挂载路径可能指向同一目录。安装还需比较待建的剩余路径。
export async function localManifest(file: string, globalRoot: string) {
  if (sameLocation(dirname(file), globalRoot)) return;
  const project = await realDirectory(dirname(file));
  const base = await realDirectory(globalRoot);
  if (sameLocation(project.path, base.path)
    || project.dev === base.dev && project.ino === base.ino && project.rest === base.rest) return;
  return join(project.path, basename(file));
}
