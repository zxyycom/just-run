import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { localAbsolute } from "./settings.ts";
import { mediaType } from "./media.ts";

export const maxBatchBytes = 64 * 1024 * 1024;
export const maxBytes = 10 * 1024 * 1024;
export class FileInputError extends Error {}
export type ObjectInfo = { sha256: string; size: number; mediaType: string };
type Source = { file: string; sha256?: string; size?: number };
type Original = ObjectInfo & { bytes: Buffer<ArrayBuffer> };

export function identify(bytes: Buffer): ObjectInfo {
  return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mediaType: mediaType(bytes) };
}

function readBytes(fd: number, size: number) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(fd, bytes, offset, size - offset, null);
    if (!n) throw Error("short read");
    offset += n;
  }
  if (fstatSync(fd).size !== size) throw Error("file changed");
  return bytes;
}

function readFile(path: string): Original {
  if (!localAbsolute(path)) throw Error("local file required");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw Error("bad size or file");
  const fd = openSync(path, "r");
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || stat.ino !== opened.ino || stat.dev !== opened.dev || stat.size !== opened.size) {
      throw Error("file changed");
    }
    const bytes = readBytes(fd, opened.size);
    return { ...identify(bytes), bytes };
  } finally {
    closeSync(fd);
  }
}

function readOriginals(files: Source[]) {
  const unique = new Map<string, Original>();
  // 同一路径共用一份快照，仍逐项核对声明。不同路径的相同内容只保留一份字节。
  const byPath = new Map<string, string>();
  let total = 0;
  const order = files.map(({ file, sha256, size }, index) => {
    let item: Original;
    const digest = byPath.get(file);
    try {
      item = digest ? unique.get(digest)! : readFile(file);
    } catch {
      throw new FileInputError(`第 ${index + 1} 项需要可读的本机普通文件，单个 ≤10 MiB`);
    }
    if (sha256 !== undefined && sha256 !== item.sha256) {
      throw new FileInputError(`第 ${index + 1} 项的 SHA-256 不符，请核对原件版本和顺序`);
    }
    if (size !== undefined && size !== item.size) throw new FileInputError(`第 ${index + 1} 项的 size 与内容不符`);
    if (!unique.has(item.sha256)) {
      total += item.size;
      if (total > maxBatchBytes) throw new FileInputError("去重后总量超过 64 MiB，请分批");
      unique.set(item.sha256, item);
    }
    byPath.set(file, item.sha256);
    return item.sha256;
  });
  const summary = { files: order.length, distinct: unique.size, bytes: total };
  return { summary, unique, order };
}

function realPath(path: string, item: number) {
  try {
    return realpathSync.native(path);
  } catch {
    throw new FileInputError(`第 ${item + 1} 项不可读，请核对文件根目录和相对路径`);
  }
}

function pathReader(root: string | undefined) {
  let base: string | undefined;
  return (path: unknown, i: number) => {
    if (!localAbsolute(root)) throw new FileInputError("请设置 OBJECT_STORE_ROOT 为本机绝对路径");
    base ??= realPath(root, i);
    if (typeof path !== "string" || !path || path.length > 1024
        || isAbsolute(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes("..")) {
      throw new FileInputError(`第 ${i + 1} 项须为根目录内的相对文件路径`);
    }
    const file = realPath(join(base, path), i);
    const name = relative(base, file);
    if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name)) {
      throw new FileInputError(`第 ${i + 1} 项的相对文件路径须指向根目录内的文件`);
    }
    return file;
  };
}

function batch(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw new FileInputError("每批需要 1–32 个文件");
  return value;
}

export function localPaths(paths: unknown, root: string | undefined) {
  const path = pathReader(root);
  return readOriginals(batch(paths).map((value, i) => ({ file: path(value, i) })));
}

// 路径受 ROOT 约束；托管内容只能从执行端另外授权的 BLOBS 读取。
export function localBatch(input: unknown, env: NodeJS.ProcessEnv) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || !("files" in input)) {
    throw new FileInputError("原件清单只接受 files 数组");
  }
  const path = pathReader(env.OBJECT_STORE_ROOT);
  const blobs = env.OBJECT_STORE_BLOBS;
  const files = batch(input.files).map((ref, i): Source => {
    if (!ref || typeof ref !== "object" || Object.keys(ref).length !== 2 || !("sha256" in ref)
        || typeof ref.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(ref.sha256)) {
      throw new FileInputError(`第 ${i + 1} 项需要 SHA-256 和 path 或 size`);
    }
    const sha256 = ref.sha256.toLowerCase();
    if ("path" in ref) return { file: path(ref.path, i), sha256 };
    if (!("size" in ref) || typeof ref.size !== "number" || !Number.isSafeInteger(ref.size)
        || ref.size < 1 || ref.size > maxBytes) throw new FileInputError(`第 ${i + 1} 项的 size 应为正整数字节数且不超过 10 MiB`);
    if (!localAbsolute(blobs)) throw new FileInputError("请为内容引用显式绑定 OBJECT_STORE_BLOBS 本机目录");
    return { file: join(blobs, sha256), sha256, size: ref.size };
  });
  return readOriginals(files);
}
