import type { SystemOneSettings } from "../settings.ts";
import { hash } from "node:crypto";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { checkRelative, type materials } from "./materials.ts";
import type { Protocol } from "./protocols.ts";

const sizeLimit = 64 * 1024 * 1024;

function matches(bytes: Buffer, type: string) {
  const tag = (offset: number, value: string) => bytes.toString("latin1", offset, offset + value.length) === value;
  switch (type) {
    case "image/png": return tag(0, "\x89PNG\r\n\x1a\n");
    case "image/jpeg": return tag(0, "\xff\xd8\xff");
    case "audio/wav": return tag(0, "RIFF") && tag(8, "WAVE");
    case "video/mp4": return tag(4, "ftyp");
    case "application/pdf": return tag(0, "%PDF-");
    default: return false;
  }
}

export function checkActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("System One：请求已取消", "AbortError");
}

async function mediaRoot(settings: SystemOneSettings, signal?: AbortSignal) {
  const { mediaRoot: directory } = await settings.read("mediaRoot");
  checkActive(signal);
  if (!directory || !isAbsolute(directory)) throw new Error("请将 mediaRoot 设置或 SYSTEM_ONE_MEDIA_ROOT 设为素材目录的绝对路径");
  try {
    return await realpath(directory);
  } catch {
    throw new Error("System One：无法访问素材目录，请检查 mediaRoot 设置或 SYSTEM_ONE_MEDIA_ROOT 和权限");
  }
}

// 同一文件句柄上检查、限量读取，多取一字节探测增长，不把变化中的附件发出去。
async function readBytes(handle: FileHandle, remaining: number, signal?: AbortSignal) {
  const info = await handle.stat();
  if (!info.isFile() || info.size > remaining) return;
  const bytes = Buffer.alloc(info.size + 1);
  let offset = 0;
  while (offset < bytes.length) {
    checkActive(signal);
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  if (offset === info.size) return bytes.subarray(0, offset);
}

async function readAttachment(root: string, file: string, remaining: number, signal?: AbortSignal) {
  const target = resolve(root, file);
  checkRelative(relative(root, target));
  const path = await realpath(target).catch(() => {
    throw new Error("System One：找不到附件，请检查相对路径和读取权限");
  });
  checkRelative(relative(root, path));

  try {
    // 打开管道本身就可能阻塞，先拒绝非普通文件。
    if (!(await stat(path)).isFile()) return;
    const handle = await open(path, "r");
    try {
      return await readBytes(handle, remaining, signal);
    } finally {
      await handle.close();
    }
  } catch {
    checkActive(signal);
    throw new Error("System One：读取附件失败，请核对文件和读取权限");
  }
}

export async function encodeInput(
  parts: ReturnType<typeof materials>, protocol: Protocol, settings: SystemOneSettings, signal?: AbortSignal,
) {
  const state = [];
  let root: string | undefined;
  let remaining = sizeLimit;
  for (const [index, part] of parts.entries()) {
    checkActive(signal);
    if (typeof part === "string") {
      state.push(protocol.text(part));
      continue;
    }
    root ??= await mediaRoot(settings, signal);
    const bytes = await readAttachment(root, part.file, remaining, signal);
    if (!bytes) throw new Error("需要大小稳定的普通文件，单次附件总量上限 64 MiB");
    remaining -= bytes.length;
    if (!matches(bytes, part.mediaType)) throw new Error("附件文件头与扩展名不符：" + part.mediaType);
    if (part.sha256 !== undefined && hash("sha256", bytes, "hex") !== part.sha256.toLowerCase()) {
      throw new Error("System One：input[" + index + "] 附件 SHA-256 不符，请核对原件版本");
    }
    state.push(protocol.attachment(part.mediaType, bytes.toString("base64")));
  }
  return { state, attachmentBytes: sizeLimit - remaining };
}
