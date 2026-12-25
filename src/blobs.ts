import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";

function normalize(digest: string): string {
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/i.test(digest)) {
    throw new Error("SHA-256 摘要必须是 64 位十六进制字符串");
  }
  return digest.toLowerCase();
}

export async function fingerprint(source: AsyncIterable<Uint8Array>, copy?: FileHandle) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of source) {
    hash.update(chunk);
    size += chunk.byteLength;
    if (copy) await copy.writeFile(chunk);
  }
  return { sha256: hash.digest("hex"), size };
}

export async function fileSha256(path: string) {
  return (await fingerprint(createReadStream(path))).sha256;
}

// 不同取件器共享同一目标的在途写入，完成或失败后不保留记录。
const writing = new Map<string, ReturnType<typeof fingerprint>>();

export function createBlobs(directory: string) {
  const root = resolve(directory);
  const keyRoot = process.platform === "win32" ? root.toLowerCase() : root;

  // 不用文件名或大小代替内容校验。下载时从校验过的同一文件句柄重新读。
  async function verified(sha256: string) {
    const path = join(root, sha256);
    let file: FileHandle;
    try {
      if (!(await lstat(path)).isFile()) return;
      file = await open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    try {
      const result = await fingerprint(file.createReadStream({ autoClose: false }));
      if (result.sha256 === sha256) return file;
    } catch (error) {
      await file.close();
      throw error;
    }
    await file.close();
  }

  async function has(digest: string): Promise<boolean> {
    const file = await verified(normalize(digest));
    if (!file) return false;
    await file.close();
    return true;
  }

  async function get(digest: string): Promise<Readable> {
    const sha256 = normalize(digest);
    const file = await verified(sha256);
    if (!file) throw new Error(sha256 + "：文件缺失或损坏，请按原摘要补件");
    return file.createReadStream({ start: 0 });
  }

  async function receive(sha256: string, source: AsyncIterable<Uint8Array>, copy?: FileHandle) {
    const result = await fingerprint(source, copy);
    if (result.sha256 !== sha256) throw new Error(sha256 + "：文件与声明的 SHA-256 摘要不符");
    return result;
  }

  async function store(sha256: string, source: AsyncIterable<Uint8Array>) {
    if (await has(sha256)) return receive(sha256, source);
    await mkdir(root, { recursive: true });
    const temp = join(root, randomUUID() + ".part");
    const file = await open(temp, "wx", 0o600);
    try {
      let result;
      try {
        result = await receive(sha256, source, file);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, join(root, sha256));
      return result;
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  // 跟随者仍须核对自己的流，首写失败则接替。
  async function put(digest: string, source: AsyncIterable<Uint8Array>): Promise<{ sha256: string; size: number }> {
    const sha256 = normalize(digest);
    const key = join(keyRoot, sha256);
    const current = writing.get(key);
    if (current) {
      if (await current.catch(() => undefined)) return receive(sha256, source);
      return put(sha256, source);
    }
    const pending = store(sha256, source);
    writing.set(key, pending);
    try {
      return await pending;
    } finally {
      writing.delete(key);
    }
  }

  return { put, has, get };
}
