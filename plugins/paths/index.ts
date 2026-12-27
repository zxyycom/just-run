import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export function absent(error: unknown) {
  if (error === null || typeof error !== "object" || Array.isArray(error)) throw error;
  if (!("code" in error) || error.code !== "ENOENT") throw error;
}

// 包名和设置标识都会作为路径使用。各平台读写同一份声明时要接受相同的名称。
export function isDeviceName(name: string) {
  return /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(name);
}

export function checkPackageName(name: string, at: string) {
  if (typeof name !== "string" || name.length > 214 || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/.test(name)
    || name.split("/").some(part => part.endsWith(".") || isDeviceName(part))) {
    throw new Error(at + "：需要包名或 @作用域/包名，不能包含路径或版本");
  }
}

// 根目录本身返回空串；跨盘或越界返回 undefined。
export function relativeWithin(root: string, file: string) {
  const path = relative(root, file);
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) return path;
}

// 从调用者指定的根逐层检查。
export async function checkDirectory(dir: string, root: string) {
  const path = relativeWithin(root, dir);
  if (path === undefined) throw new Error(dir + "：超出目录 " + root);
  let current = root;
  for (const part of path ? ["", ...path.split(sep)] : [""]) {
    current = join(current, part);
    const info = await lstat(current).catch(absent);
    if (!info) break;
    if (!info.isDirectory()) throw new Error(current + "：需要普通目录");
  }
}

export async function regularFile(file: string) {
  const info = await lstat(file, { bigint: true }).catch(absent);
  if (!info) return;
  if (!info.isFile()) throw new Error(file + "：需要普通文件");
  return info;
}
