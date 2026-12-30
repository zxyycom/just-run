import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

// 真实目录是本地引用的基准；命中全局根或其别名时不能再向上借用外层项目。
export async function localManifest(file: string, globalRoot: string) {
  const root = await realpath(dirname(file));
  const global = await realpath(globalRoot).catch(absent);
  if (sameLocation(dirname(file), globalRoot) || (global && sameLocation(root, global))) return;
  return join(root, "jr.yaml");
}
