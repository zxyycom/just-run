import { createHash } from "node:crypto";
import { lstatSync, openSync, closeSync, fstatSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { mediaType } from "./media.ts";

export const maxBatchBytes = 64 * 1024 * 1024;
export const maxBytes = 10 * 1024 * 1024;
export class FileInputError extends Error {}
export type ObjectInfo = { sha256: string; size: number; mediaType: string };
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

function readFile(file: string): Original {
  if (!file.trim() || /^(?:[a-z]+:\/\/|[\\/]{2})/i.test(file)) throw Error("local file required");
  const path = resolve(file);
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

export function originals(files: string[], expected?: string[]) {
  if (files.length < 1 || files.length > 32) throw new FileInputError("每批需要 1–32 个文件");
  if (expected && expected.length !== files.length) throw new FileInputError("SHA-256 数量须与输入位置一一对应，重复文件也要指定");
  const unique = new Map<string, Original>();
  let total = 0;
  const order = files.map((file, index) => {
    if (expected && !/^[a-f0-9]{64}$/i.test(expected[index])) {
      throw new FileInputError("第 " + (index + 1) + " 个输入的 SHA-256 应为 64 位十六进制");
    }
    let item: Original;
    try {
      item = readFile(file);
    } catch {
      throw new FileInputError(`第 ${index + 1} 个输入需要可读的本机普通文件，单个 ≤10 MiB`);
    }
    if (expected && expected[index].toLowerCase() !== item.sha256) {
      throw new FileInputError("第 " + (index + 1) + " 个输入的 SHA-256 不符，请核对原件版本和顺序");
    }
    if (!unique.has(item.sha256)) {
      total += item.size;
      if (total > maxBatchBytes) throw new FileInputError("去重后总量超过 64 MiB，请分批");
      unique.set(item.sha256, item);
    }
    return item.sha256;
  });
  const summary = { files: order.length, distinct: unique.size, bytes: total };
  return { summary, unique, order };
}
