import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Json } from "@just-run/contracts";
import { maxDocumentBytes, parseRequest } from "./document.ts";

// 包根可以是包管理器建立的链接。根以内不跟随文件链接或中间目录链接。
function localName(root: string, path: string, from: string) {
  if (/^[\\/]|[:\0\r\n]/.test(path) || !/\.(json|ya?ml)$/i.test(path)) {
    throw new Error(path + "：数据引用需要项目内的 JSON 或 YAML 相对路径");
  }
  const name = relative(root, resolve(root, dirname(from), path));
  if (!name || isAbsolute(name) || name === ".." || name.startsWith(".." + sep)) {
    throw new Error(path + "：数据引用超出项目目录");
  }
  return name;
}

function read(root: string, name: string, limit = maxDocumentBytes) {
  try {
    let file = root;
    const parts = name.split(sep);
    for (const [i, part] of parts.entries()) {
      file = join(file, part);
      const info = lstatSync(file);
      if (info.isSymbolicLink()) throw new Error("数据引用不允许经过链接 " + part);
      if (i === parts.length - 1) {
        if (!info.isFile()) throw new Error("需要普通文件");
        if (info.size > limit) throw new Error("数据文件读取超限");
      } else if (!info.isDirectory()) throw new Error(part + " 不是目录");
    }
    const data = readFileSync(file);
    const format = extname(name).toLowerCase() === ".json" ? "json" : "yaml";
    return { value: parseRequest(data.toString("utf8"), format), bytes: data.length };
  } catch (cause) {
    throw new Error(name + "：无法读取数据，" + (cause instanceof Error ? cause.message : "文件无效"), { cause });
  }
}

export function readData(root: string, path: string) {
  return read(root, localName(root, path, "")).value;
}

// 缓存仅限一次展开。回指清单时使用调用方选定的原文，不从磁盘另读一版。
export function dataFiles(file: string, doc: Json, onRead?: (path: string) => void) {
  const root = dirname(resolve(file));
  const key = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
  const files = new Map([[key(basename(file)), { file: "", root: doc }]]);
  let remaining = 16 * 1024 * 1024;
  return (path: string, from: string) => {
    if (/^https?:/i.test(file)) throw new Error("远程清单不能引用本地数据");
    const name = localName(root, path, from);
    const prior = files.get(key(name));
    if (prior) return prior;
    const { value, bytes } = read(root, name, Math.min(maxDocumentBytes, remaining));
    onRead?.(join(root, name));
    remaining -= bytes;
    const next = { file: name, root: value };
    files.set(key(name), next);
    return next;
  };
}
