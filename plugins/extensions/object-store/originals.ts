import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { checkCount, checkSize, checkTotal, defaultLimits, FileInputError, type Limits } from "./limits.ts";
import { localAbsolute, type Files } from "./paths.ts";
export { FileInputError } from "./limits.ts";

export const maxBatchBytes = defaultLimits.maxBatchBytes;
export const maxBytes = defaultLimits.maxBytes;
const chunkSize = 1024 * 1024;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
export type ObjectInfo = { sha256: string; size: number; mediaType: string };
export type FileSource = { path: string; sha256?: string } | { sha256: string; size: number };
export type Original = ObjectInfo & ({ bytes: Buffer<ArrayBuffer> } | { file: string });

// 只有准备方提供快照。读取时直接填入内存，或逐块写出；核对版本和总量后才保留。
export type Snapshot = { keep(sha256: string): void } & ({ kind: "memory"; bytes: Buffer<ArrayBuffer> } | {
  kind: "disk";
  output: AsyncDisposable;
  write(chunk: Buffer, offset: number): Promise<void>;
  discard(): Promise<void>;
});
type Capture = (index: number, size: number) => Promise<Snapshot>;
type Checked = Pick<ObjectInfo, "sha256" | "size"> & { snapshot?: Snapshot };
type ReadOptions = {
  limits: Limits;
  remainingBytes: number;
  scratch(size: number): Buffer<ArrayBuffer>;
  signal?: AbortSignal;
  capture?: Capture;
};

function unchanged(before: BigIntStats, after: BigIntStats) {
  return after.isFile() && before.ino === after.ino && before.dev === after.dev && before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

export async function fileOperation<T>(operation: () => Promise<T>, diagnostic: string): Promise<T> {
  try {
    return await operation();
  } catch (cause) {
    throw new FileInputError(diagnostic, { cause });
  }
}

export async function openFile(path: string, flags: number | string, diagnostic: string, mode?: number) {
  const handle = await fileOperation(() => open(path, flags, mode), diagnostic);
  return { handle, [Symbol.asyncDispose]: () => fileOperation(() => handle.close(), diagnostic + "（关闭句柄）") };
}

async function readFile(path: string, i: number, options: ReadOptions): Promise<Checked> {
  const { limits, remainingBytes, scratch, signal, capture } = options;
  signal?.throwIfAborted();
  const sourceError = `第 ${i + 1} 项原件不可读，请核对本机文件和权限`;
  const changed = `第 ${i + 1} 项原件在核验期间发生变化，请重试`;
  if (!localAbsolute(path)) throw new FileInputError(sourceError);
  const stat = await fileOperation(() => lstat(path, { bigint: true }), sourceError);
  if (!stat.isFile()) throw new FileInputError(`第 ${i + 1} 项须为本机普通文件`);
  const size = Number(stat.size);
  checkSize(size, limits, i);
  signal?.throwIfAborted();
  await using source = await openFile(path, readFlags, sourceError);
  const file = source.handle;
  // NOFOLLOW 约束末级；核对规范路径可以发现解析后仍存在的父目录替换。
  if (!unchanged(stat, await fileOperation(() => file.stat({ bigint: true }), sourceError))
      || await fileOperation(() => realpath(path), sourceError) !== path) throw new FileInputError(changed);
  signal?.throwIfAborted();
  // 超出剩余总量的候选仍可能是重复内容，只计算摘要，不占快照空间。
  const snapshot = capture && size <= remainingBytes ? await capture(i, size) : undefined;
  const bytes = snapshot?.kind === "memory" ? snapshot.bytes : undefined;
  const disk = snapshot?.kind === "disk" ? snapshot : undefined;
  await using output = disk?.output;
  const hash = createHash("sha256");
  const buffer = bytes ?? scratch(size);
  let offset = 0;
  while (offset < size) {
    signal?.throwIfAborted();
    const start = bytes ? offset : 0;
    const { bytesRead } = await fileOperation(() => file.read(buffer, start, Math.min(size - offset, chunkSize), null), sourceError);
    signal?.throwIfAborted();
    if (!bytesRead) throw new FileInputError(changed + "（提前读到文件末尾）");
    const chunk = buffer.subarray(start, start + bytesRead);
    hash.update(chunk);
    if (disk) await disk.write(chunk, offset);
    offset += bytesRead;
  }
  signal?.throwIfAborted();
  if (!unchanged(stat, await fileOperation(() => file.stat({ bigint: true }), sourceError))
      || !unchanged(stat, await fileOperation(() => lstat(path, { bigint: true }), sourceError))
      || await fileOperation(() => realpath(path), sourceError) !== path) throw new FileInputError(changed);
  signal?.throwIfAborted();
  return { sha256: hash.digest("hex"), size, snapshot };
}

function realPath(path: string, i: number) {
  return fileOperation(() => realpath(path), `第 ${i + 1} 项不可读，请核对文件根目录和相对路径`);
}

// 路径受 ROOT 约束；托管内容只能从执行端另外授权的 BLOBS 读取。
function pathReader({ OBJECT_STORE_ROOT: root, OBJECT_STORE_BLOBS: blobs }: Files) {
  let base: string | undefined;
  let blobBase: string | undefined;
  return async (source: FileSource, i: number) => {
    if ("size" in source) {
      if (!localAbsolute(blobs)) throw new FileInputError("请为内容引用显式绑定 OBJECT_STORE_BLOBS 本机目录");
      blobBase ??= await realPath(blobs, i);
      return join(blobBase, source.sha256);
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

export async function readOriginals(files: FileSource[], env: Files, limits: Limits,
  signal?: AbortSignal, capture?: Capture) {
  const path = pathReader(env);
  let buffer: Buffer<ArrayBuffer> | undefined;
  // 小件按需分配；连续变大的原件按倍数扩容，整批复用至多一块读缓冲。
  function scratch(size: number) {
    const needed = Math.min(size, chunkSize);
    if (!buffer || buffer.length < needed) {
      buffer = Buffer.alloc(Math.min(chunkSize, Math.max(needed, (buffer?.length ?? 0) * 2)));
    }
    return buffer;
  }
  const byPath = new Map<string, Checked>();
  const seen = new Set<string>();
  const order: string[] = [];
  let total = 0;
  for (const [i, source] of files.entries()) {
    signal?.throwIfAborted();
    const file = await path(source, i);
    const cached = byPath.get(file);
    const { sha256, size, snapshot } = cached ?? await readFile(file, i, {
      limits, remainingBytes: limits.maxBatchBytes - total, scratch, signal, capture,
    });
    signal?.throwIfAborted();
    if (source.sha256 !== undefined && source.sha256 !== sha256) {
      throw new FileInputError(`第 ${i + 1} 项的 SHA-256 不符，请核对原件版本和顺序`);
    }
    if ("size" in source && source.size !== size) throw new FileInputError(`第 ${i + 1} 项的 size 与内容不符`);
    if (!seen.has(sha256)) {
      checkTotal(total + size, limits);
      total += size;
      seen.add(sha256);
      snapshot?.keep(sha256);
    } else if (snapshot?.kind === "disk") {
      await snapshot.discard();
    }
    if (!cached) byPath.set(file, { sha256, size });
    if (capture) order.push(sha256);
  }
  signal?.throwIfAborted();
  return { summary: { files: files.length, distinct: seen.size, bytes: total }, order };
}

function batch(value: unknown, limits: Limits): unknown[] {
  if (!Array.isArray(value)) throw new FileInputError("每批需要文件数组");
  checkCount(value.length, limits);
  return value;
}

function relativePath(path: unknown, i: number) {
  if (typeof path !== "string" || !path || path.length > 1024
      || isAbsolute(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes("..")) {
    throw new FileInputError(`第 ${i + 1} 项须为根目录内的相对文件路径`);
  }
  return path;
}

function source(value: unknown, i: number, limits: Limits): FileSource {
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
  checkSize(ref.size, limits, i);
  return { sha256, size: ref.size };
}

export function manifest(input: unknown, limits: Limits) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 || !("files" in input)) {
    throw new FileInputError("原件清单只接受 files 数组");
  }
  return Array.from(batch(input.files, limits), (value, i) => source(value, i, limits));
}

export function pathList(paths: unknown, limits: Limits) {
  return Array.from(batch(paths, limits), (value, i) => ({ path: relativePath(value, i) }));
}

export async function checkBatch(input: unknown, env: Files, signal?: AbortSignal, limits: Limits = defaultLimits) {
  signal?.throwIfAborted();
  try {
    return (await readOriginals(manifest(input, limits), env, limits, signal)).summary;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}
