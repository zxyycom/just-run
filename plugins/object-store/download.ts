import { createHash, randomUUID } from "node:crypto";
import { link, lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, parse } from "node:path";
import type { ObjectInfo } from "./originals.ts";
import { StorageError } from "./r2.ts";
import { localAbsolute } from "./settings.ts";

class DownloadError extends Error {}

function checkCancellation(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("对象取回已取消", "AbortError");
}

// 此函数持有响应流；无论读取、写入或取消失败，都释放流锁。
async function writeResponse(response: Response, file: FileHandle, info: ObjectInfo, signal: AbortSignal) {
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadError("对象读取响应无效");
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const hash = createHash("sha256");
    let size = 0;
    while (true) {
      checkCancellation(signal);
      const part = await reader.read();
      checkCancellation(signal);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > info.size) throw new DownloadError("对象长度超过回执声明");
      hash.update(part.value);
      let offset = 0;
      while (offset < part.value.byteLength) {
        checkCancellation(signal);
        const { bytesWritten } = await file.write(part.value, offset, part.value.byteLength - offset);
        if (!bytesWritten) throw new DownloadError("输出文件写入失败");
        offset += bytesWritten;
      }
    }
    if (size !== info.size || hash.digest("hex") !== info.sha256) throw new DownloadError("对象长度或摘要与回执不符");
  } catch (error) {
    checkCancellation(signal);
    if (error instanceof DownloadError) throw error;
    throw new DownloadError("对象读取或写入失败，请核对网络和输出目录");
  } finally {
    signal.removeEventListener("abort", cancel);
    try { await reader.cancel(); } catch { /* 流可能已出错或关闭 */ }
    reader.releaseLock();
  }
}

export async function download(info: ObjectInfo, output: string, signal: AbortSignal, read: () => Promise<Response>) {
  if (!localAbsolute(output) || output === parse(output).root || /[\\/]$/.test(output)
    || [".", ".."].includes(basename(output))) {
    throw new DownloadError("取回目标须为本机绝对新文件路径");
  }
  checkCancellation(signal);
  const existing = await lstat(output).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw new DownloadError("无法检查输出目标，请核对目录和权限");
  });
  if (existing) throw new DownloadError("目标已存在，请选择新的输出路径");

  let temp: string | undefined;
  let file: FileHandle | undefined;
  let delivered = false;
  let failure: unknown;
  let cleanupFailed = false;
  try {
    checkCancellation(signal);
    const candidate = join(dirname(output), `.jr-fetch-${randomUUID()}.tmp`);
    file = await open(candidate, "wx", 0o600);
    temp = candidate;
    let response: Response;
    try {
      response = await read();
    } catch (error) {
      checkCancellation(signal);
      if (error instanceof StorageError) throw error;
      throw new DownloadError("对象读取失败，请核对网络和存储权限");
    }
    await writeResponse(response, file, info, signal);
    await file.close();
    file = undefined;
    checkCancellation(signal);
    try {
      await link(temp, output);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        throw new DownloadError("目标已存在，请选择新的输出路径");
      }
      throw error;
    }
    delivered = true;
  } catch (error) {
    if (signal.aborted && !delivered) failure = new DOMException("对象取回已取消", "AbortError");
    else if (error instanceof DownloadError || error instanceof StorageError) failure = error;
    else failure = new DownloadError("对象取回失败，请核对输出目录、权限和网络");
  } finally {
    if (file) try { await file.close(); } catch { cleanupFailed = true; }
    if (temp) try { await unlink(temp); } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) cleanupFailed = true;
    }
  }
  if (cleanupFailed) {
    if (delivered) throw new DownloadError("对象已交付，但临时文件清理失败；请检查输出目录，勿直接重试到同一目标");
    throw new DownloadError("对象未交付，临时文件清理失败；请检查输出目录");
  }
  if (failure) throw failure;
  return { path: output, sha256: info.sha256, size: info.size };
}
