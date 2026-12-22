import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { localAbsolute } from "./settings.ts";
import { mediaType } from "./media.ts";

export const maxBatchBytes = 64 * 1024 * 1024;
export const maxBytes = 10 * 1024 * 1024;
const chunkSize = 1024 * 1024;
export class FileInputError extends Error {}
export type ObjectInfo = { sha256: string; size: number; mediaType: string };
export type FileSource = { path: string; sha256?: string } | { sha256: string; size: number };
type Content = { sha256: string; size: number; bytes?: Buffer<ArrayBuffer> };
export type Original = ObjectInfo & { bytes: Buffer<ArrayBuffer> };

export function identify(bytes: Buffer): ObjectInfo {
  return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mediaType: mediaType(bytes) };
}

function unchanged(before: Stats, after: Stats) {
  return after.isFile() && before.ino === after.ino && before.dev === after.dev && before.size === after.size
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

// 检查复用同一个小块；上传直接分块读入快照，不拼接或重读原件。
async function readFile(path: string, scratch: Buffer<ArrayBuffer> | undefined, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!localAbsolute(path)) throw Error("local file required");
  const stat = await lstat(path);
  const size = stat.size;
  if (!stat.isFile() || size < 1 || size > maxBytes) throw Error("bad size or file");
  await using file = await open(path, "r");
  if (!unchanged(stat, await file.stat())) throw Error("file changed");
  const buffer = scratch ?? Buffer.alloc(size);
  const hash = createHash("sha256");
  let offset = 0;
  while (offset < size) {
    signal?.throwIfAborted();
    const start = scratch ? 0 : offset;
    const { bytesRead } = await file.read(buffer, start, Math.min(size - offset, chunkSize), null);
    if (!bytesRead) throw Error("short read");
    hash.update(buffer.subarray(start, start + bytesRead));
    offset += bytesRead;
  }
  if (!unchanged(stat, await lstat(path))) throw Error("file changed");
  return { sha256: hash.digest("hex"), size, bytes: scratch ? undefined : buffer };
}

async function realPath(path: string, i: number) {
  try {
    return await realpath(path);
  } catch {
    throw new FileInputError(`第 ${i + 1} 项不可读，请核对文件根目录和相对路径`);
  }
}

// 路径受 ROOT 约束；托管内容只能从执行端另外授权的 BLOBS 读取。
function pathReader({ OBJECT_STORE_ROOT: root, OBJECT_STORE_BLOBS: blobs }: NodeJS.ProcessEnv) {
  let base: string | undefined;
  return async (source: FileSource, i: number) => {
    if ("size" in source) {
      if (!localAbsolute(blobs)) throw new FileInputError("请为内容引用显式绑定 OBJECT_STORE_BLOBS 本机目录");
      return join(blobs, source.sha256);
    }
    if (!localAbsolute(root)) throw new FileInputError("请设置 OBJECT_STORE_ROOT 为本机绝对路径");
    base ??= await realPath(root, i);
    const file = await realPath(join(base, source.path), i);
    const name = relative(base, file);
    if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name)) {
      throw new FileInputError(`第 ${i + 1} 项的相对文件路径须指向根目录内的文件`);
    }
    return file;
  };
}

async function readOriginals(files: FileSource[], env: NodeJS.ProcessEnv, keepBytes: boolean, signal?: AbortSignal) {
  const path = pathReader(env);
  const scratch = keepBytes ? undefined : Buffer.alloc(chunkSize);
  const byPath = new Map<string, Content>();
  const seen = new Set<string>();
  const unique = new Map<string, Original>();
  const order: string[] = [];
  let total = 0;
  for (const [i, source] of files.entries()) {
    signal?.throwIfAborted();
    let file: string;
    let item: Content;
    try {
      file = await path(source, i);
      item = byPath.get(file) ?? await readFile(file, scratch, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof FileInputError) throw error;
      throw new FileInputError(`第 ${i + 1} 项需要可读的本机普通文件，单个 ≤10 MiB`);
    }
    signal?.throwIfAborted();
    const { sha256, size, bytes } = item;
    if (source.sha256 !== undefined && source.sha256 !== sha256) {
      throw new FileInputError(`第 ${i + 1} 项的 SHA-256 不符，请核对原件版本和顺序`);
    }
    if ("size" in source && source.size !== size) throw new FileInputError(`第 ${i + 1} 项的 size 与内容不符`);
    // 路径表只记实际版本，不为同内容的不同路径各保留一份快照。
    byPath.set(file, { sha256, size });
    order.push(sha256);
    if (seen.has(sha256)) continue;
    total += size;
    if (total > maxBatchBytes) throw new FileInputError("去重后总量超过 64 MiB，请分批");
    seen.add(sha256);
    if (bytes) unique.set(sha256, { sha256, size, bytes, mediaType: mediaType(bytes) });
  }
  const summary = { files: order.length, distinct: seen.size, bytes: total };
  return { summary, unique, order };
}

function batch(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw new FileInputError("每批需要 1–32 个文件");
  return value;
}

function relativePath(path: unknown, i: number) {
  if (typeof path !== "string" || !path || path.length > 1024
      || isAbsolute(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes("..")) {
    throw new FileInputError(`第 ${i + 1} 项须为根目录内的相对文件路径`);
  }
  return path;
}

function source(value: unknown, i: number): FileSource {
  const invalid = `第 ${i + 1} 项需要 path（可附 SHA-256）或 SHA-256 和 size`;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FileInputError(invalid);
  const ref = { ...value };
  const count = Object.keys(ref).length;
  if (count === 1 && "path" in ref) return { path: relativePath(ref.path, i) };
  if (count !== 2 || !("sha256" in ref) || typeof ref.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(ref.sha256)) {
    throw new FileInputError(invalid);
  }
  const sha256 = ref.sha256.toLowerCase();
  if ("path" in ref) return { path: relativePath(ref.path, i), sha256 };
  if (!("size" in ref)) throw new FileInputError(invalid);
  if (typeof ref.size !== "number" || !Number.isSafeInteger(ref.size) || ref.size < 1 || ref.size > maxBytes) {
    throw new FileInputError(`第 ${i + 1} 项的 size 应为正整数字节数且不超过 10 MiB`);
  }
  return { sha256, size: ref.size };
}

function manifest(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 || !("files" in input)) {
    throw new FileInputError("原件清单只接受 files 数组");
  }
  return Array.from(batch(input.files), source);
}

export async function localPaths(paths: unknown, root: string | undefined, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const files = Array.from(batch(paths), (value, i) => ({ path: relativePath(value, i) }));
  return readOriginals(files, { OBJECT_STORE_ROOT: root }, true, signal);
}

export async function localBatch(input: unknown, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return readOriginals(manifest(input), env, true, signal);
}

export async function checkBatch(input: unknown, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return (await readOriginals(manifest(input), env, false, signal)).summary;
}
