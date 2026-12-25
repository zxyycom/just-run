import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { localAbsolute } from "./settings.ts";
import { mediaHeadBytes, mediaTailBytes, mediaType, mediaTypeParts } from "./media.ts";
import { checkCount, checkSize, checkTotal, defaultLimits, FileInputError, type Limits } from "./policy.ts";
export { FileInputError } from "./policy.ts";

export const maxBatchBytes = defaultLimits.maxBatchBytes;
export const maxBytes = defaultLimits.maxBytes;
const memoryBudget = 8 * 1024 * 1024;
const chunkSize = 1024 * 1024;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
export type ObjectInfo = { sha256: string; size: number; mediaType: string };
export type FileSource = { path: string; sha256?: string } | { sha256: string; size: number };
export type Original = ObjectInfo & ({ bytes: Buffer<ArrayBuffer> } | { file: string });
type FileVersion = Pick<ObjectInfo, "sha256" | "size">;
type Checked = FileVersion & { checked: true };
type Content = Original | Checked;

export function identify(bytes: Buffer): ObjectInfo {
  return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mediaType: mediaType(bytes) };
}

function unchanged(before: BigIntStats, after: BigIntStats) {
  return after.isFile() && before.ino === after.ino && before.dev === after.dev && before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

async function fileOperation<T>(operation: () => Promise<T>, diagnostic: string): Promise<T> {
  try {
    return await operation();
  } catch (cause) {
    throw new FileInputError(diagnostic, { cause });
  }
}

async function openFile(path: string, flags: number | string, diagnostic: string, mode?: number) {
  const handle = await fileOperation(() => open(path, flags, mode), diagnostic);
  return { handle, [Symbol.asyncDispose]: () => fileOperation(() => handle.close(), diagnostic + "（关闭句柄）") };
}

// 单次读取同时计算摘要、类型和快照；失败时由批次清理整个私有目录。
async function readFile(path: string, i: number, remaining: { memoryBytes: number; snapshotBytes: number },
  scratch: () => Buffer<ArrayBuffer>, snapshot: () => Promise<string>, limits: Limits, signal?: AbortSignal): Promise<Content> {
  signal?.throwIfAborted();
  const sourceError = `第 ${i + 1} 项原件不可读，请核对本机文件和权限`;
  const snapshotError = `第 ${i + 1} 项无法写入临时快照，请核对系统临时目录的权限和可用空间`;
  const changed = `第 ${i + 1} 项原件在核验期间发生变化，请重试`;
  if (!localAbsolute(path)) throw new FileInputError(sourceError);
  const stat = await fileOperation(() => lstat(path, { bigint: true }), sourceError);
  if (!stat.isFile()) throw new FileInputError(`第 ${i + 1} 项须为本机普通文件`);
  const size = Number(stat.size);
  checkSize(size, limits);
  signal?.throwIfAborted();
  await using source = await openFile(path, readFlags, sourceError);
  const file = source.handle;
  // NOFOLLOW 约束末级；核对规范路径可以发现解析后仍存在的父目录替换。
  if (!unchanged(stat, await fileOperation(() => file.stat({ bigint: true }), sourceError))
      || await fileOperation(() => realpath(path), sourceError) !== path) throw new FileInputError(changed);
  signal?.throwIfAborted();
  // 超出剩余总量的候选仍可能是重复内容，只计算摘要，不占快照空间。
  const keep = size <= remaining.snapshotBytes;
  const bytes = keep && size <= remaining.memoryBytes ? Buffer.alloc(size) : undefined;
  const disk = keep && !bytes ? {
    file: await fileOperation(snapshot, snapshotError),
    head: Buffer.alloc(Math.min(size, mediaHeadBytes)),
    tail: Buffer.alloc(Math.min(size, mediaTailBytes)),
  } : undefined;
  signal?.throwIfAborted();
  await using output = disk ? await openFile(disk.file, "wx", snapshotError, 0o600) : undefined;
  const hash = createHash("sha256");
  const buffer = bytes ?? scratch();
  let offset = 0;
  while (offset < size) {
    signal?.throwIfAborted();
    const start = bytes ? offset : 0;
    const { bytesRead } = await fileOperation(() => file.read(buffer, start, Math.min(size - offset, chunkSize), null), sourceError);
    signal?.throwIfAborted();
    if (!bytesRead) throw new FileInputError(changed + "（提前读到文件末尾）");
    const chunk = buffer.subarray(start, start + bytesRead);
    hash.update(chunk);
    if (disk && output) {
      const { head, tail } = disk;
      if (offset < head.length) chunk.copy(head, offset);
      const tailStart = size - tail.length;
      if (offset + bytesRead > tailStart) chunk.copy(tail, Math.max(offset - tailStart, 0), Math.max(tailStart - offset, 0));
      let written = 0;
      while (written < bytesRead) {
        signal?.throwIfAborted();
        const { bytesWritten } = await fileOperation(() => output.handle.write(chunk, written, bytesRead - written), snapshotError);
        if (!bytesWritten) throw new FileInputError(snapshotError + "（写入无进展）");
        written += bytesWritten;
      }
    }
    offset += bytesRead;
  }
  signal?.throwIfAborted();
  if (!unchanged(stat, await fileOperation(() => file.stat({ bigint: true }), sourceError))
      || !unchanged(stat, await fileOperation(() => lstat(path, { bigint: true }), sourceError))
      || await fileOperation(() => realpath(path), sourceError) !== path) throw new FileInputError(changed);
  signal?.throwIfAborted();
  const info = { sha256: hash.digest("hex"), size };
  if (bytes) return { ...info, bytes, mediaType: mediaType(bytes) };
  if (disk) return { ...info, file: disk.file, mediaType: mediaTypeParts(disk.head, disk.tail, size) };
  return { ...info, checked: true };
}

function realPath(path: string, i: number) {
  return fileOperation(() => realpath(path), `第 ${i + 1} 项不可读，请核对文件根目录和相对路径`);
}

// 路径受 ROOT 约束；托管内容只能从执行端另外授权的 BLOBS 读取。
function pathReader({ OBJECT_STORE_ROOT: root, OBJECT_STORE_BLOBS: blobs }: NodeJS.ProcessEnv) {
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

function removeSnapshot(path: string, recursive = false) {
  return fileOperation(() => rm(path, { recursive, force: true }), "无法清理临时快照，请核对系统临时目录的权限");
}

async function readOriginals(files: FileSource[], env: NodeJS.ProcessEnv, keep: boolean, limits: Limits, signal?: AbortSignal) {
  const path = pathReader(env);
  let buffer: Buffer<ArrayBuffer> | undefined;
  const scratch = () => buffer ??= Buffer.alloc(chunkSize);
  let directory: string | undefined;
  let serial = 0;
  const dispose = async () => {
    if (!directory) return;
    await removeSnapshot(directory, true);
    directory = undefined;
  };
  const snapshot = async () => {
    directory ??= await mkdtemp(join(tmpdir(), "jr-object-store-"));
    return join(directory, String(serial++));
  };
  const byPath = new Map<string, Checked>();
  const seen = new Set<string>();
  const unique = new Map<string, Original>();
  const order: string[] = [];
  let total = 0;
  let memory = 0;
  try {
    for (const [i, source] of files.entries()) {
      signal?.throwIfAborted();
      const file = await path(source, i);
      const item = byPath.get(file) ?? await readFile(file, i, {
        memoryBytes: memoryBudget - memory,
        snapshotBytes: keep ? limits.maxBatchBytes - total : 0,
      }, scratch, snapshot, limits, signal);
      signal?.throwIfAborted();
      const { sha256, size } = item;
      if (source.sha256 !== undefined && source.sha256 !== sha256) {
        throw new FileInputError(`第 ${i + 1} 项的 SHA-256 不符，请核对原件版本和顺序`);
      }
      if ("size" in source && source.size !== size) throw new FileInputError(`第 ${i + 1} 项的 size 与内容不符`);
      if (!seen.has(sha256)) {
        checkTotal(total + size, limits);
        total += size;
        seen.add(sha256);
        if (!("checked" in item)) {
          unique.set(sha256, item);
          if ("bytes" in item) memory += size;
        }
      } else if ("file" in item) {
        await removeSnapshot(item.file);
      }
      byPath.set(file, { sha256, size, checked: true });
      order.push(sha256);
    }
    signal?.throwIfAborted();
    return { summary: { files: order.length, distinct: seen.size, bytes: total }, unique, order, [Symbol.asyncDispose]: dispose };
  } catch (error) {
    const failure = signal?.aborted ? signal.reason : error;
    try {
      await dispose();
    } catch (cleanup) {
      throw new FileInputError("原件核验未完成且无法清理临时快照，请核对系统临时目录",
        { cause: new AggregateError([failure, cleanup]) });
    }
    signal?.throwIfAborted();
    throw failure;
  }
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
  if (typeof ref.size !== "number" || !Number.isSafeInteger(ref.size) || ref.size < 1) {
    throw new FileInputError(`第 ${i + 1} 项的 size 应为正整数字节数`);
  }
  checkSize(ref.size, limits);
  return { sha256, size: ref.size };
}

function manifest(input: unknown, limits: Limits) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 || !("files" in input)) {
    throw new FileInputError("原件清单只接受 files 数组");
  }
  return Array.from(batch(input.files, limits), (value, i) => source(value, i, limits));
}

export async function localPaths(paths: unknown, root: string | undefined, signal?: AbortSignal, limits: Limits = defaultLimits) {
  signal?.throwIfAborted();
  const files = Array.from(batch(paths, limits), (value, i) => ({ path: relativePath(value, i) }));
  return readOriginals(files, { OBJECT_STORE_ROOT: root }, true, limits, signal);
}

export async function localBatch(input: unknown, env: NodeJS.ProcessEnv, signal?: AbortSignal, limits: Limits = defaultLimits) {
  signal?.throwIfAborted();
  return readOriginals(manifest(input, limits), env, true, limits, signal);
}

export async function checkBatch(input: unknown, env: NodeJS.ProcessEnv, signal?: AbortSignal, limits: Limits = defaultLimits) {
  signal?.throwIfAborted();
  return (await readOriginals(manifest(input, limits), env, false, limits, signal)).summary;
}
