import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultLimits, FileInputError, type Limits } from "./limits.ts";
import { mediaHeadBytes, mediaTailBytes, mediaType, mediaTypeParts } from "./media.ts";
import {
  fileOperation, manifest, openFile, pathList, readOriginals, type FileSource, type ObjectInfo, type Original, type Snapshot,
} from "./originals.ts";
import type { Files } from "./paths.ts";

const memoryBudget = 8 * 1024 * 1024;

export function identify(bytes: Buffer): ObjectInfo {
  return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mediaType: mediaType(bytes) };
}

function removeSnapshot(path: string, recursive = false) {
  return fileOperation(() => rm(path, { recursive, force: true }), "无法清理临时快照，请核对系统临时目录的权限");
}

// 上传才保留原件和识别媒体类型。一个批次共用内存预算与按需创建的私有目录。
async function snapshotBatch(files: FileSource[], env: Files, limits: Limits, signal?: AbortSignal) {
  const unique = new Map<string, Original>();
  let memoryBytes = 0;
  let directory: string | undefined;
  const dispose = async () => {
    if (!directory) return;
    await removeSnapshot(directory, true);
    directory = undefined;
  };

  async function capture(index: number, size: number): Promise<Snapshot> {
    if (size <= memoryBudget - memoryBytes) {
      const bytes = Buffer.alloc(size);
      function keep(sha256: string) {
        unique.set(sha256, { sha256, size, bytes, mediaType: mediaType(bytes) });
        memoryBytes += size;
      }
      return { kind: "memory", bytes, keep };
    }
    const diagnostic = `第 ${index + 1} 项无法写入临时快照，请核对系统临时目录的权限和可用空间`;
    directory ??= await fileOperation(() => mkdtemp(join(tmpdir(), "jr-object-store-")), diagnostic);
    const file = join(directory, String(index));
    const head = Buffer.alloc(Math.min(size, mediaHeadBytes));
    const tail = Buffer.alloc(Math.min(size, mediaTailBytes));
    signal?.throwIfAborted();
    const output = await openFile(file, "wx", diagnostic, 0o600);
    async function write(chunk: Buffer, offset: number) {
      if (offset < head.length) chunk.copy(head, offset);
      const tailStart = size - tail.length;
      if (offset + chunk.length > tailStart) chunk.copy(tail, Math.max(offset - tailStart, 0), Math.max(tailStart - offset, 0));
      let written = 0;
      while (written < chunk.length) {
        signal?.throwIfAborted();
        const { bytesWritten } = await fileOperation(() => output.handle.write(chunk, written, chunk.length - written), diagnostic);
        if (!bytesWritten) throw new FileInputError(diagnostic + "（写入无进展）");
        written += bytesWritten;
      }
    }
    function keep(sha256: string) {
      unique.set(sha256, { sha256, size, file, mediaType: mediaTypeParts(head, tail, size) });
    }
    return { kind: "disk", output, write, keep, discard: () => removeSnapshot(file) };
  }

  try {
    const { summary, order } = await readOriginals(files, env, limits, signal, capture);
    return { summary, unique, order, [Symbol.asyncDispose]: dispose };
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

export async function localPaths(paths: unknown, root: string | undefined, signal?: AbortSignal, limits: Limits = defaultLimits) {
  signal?.throwIfAborted();
  const files = pathList(paths, limits);
  return snapshotBatch(files, { OBJECT_STORE_ROOT: root }, limits, signal);
}

export async function localBatch(input: unknown, env: Files, signal?: AbortSignal, limits: Limits = defaultLimits) {
  signal?.throwIfAborted();
  return snapshotBatch(manifest(input, limits), env, limits, signal);
}
