import { createHash, randomUUID } from "node:crypto";
import { link, lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { dirname, join, parse } from "node:path";
import type { ObjectInfo } from "./originals.ts";
import { StorageError } from "./r2.ts";
import { localAbsolute } from "./settings.ts";

class DownloadError extends Error {}

function cancellationError() {
  return new DOMException("对象取回已取消", "AbortError");
}

function checkCancellation(signal: AbortSignal) {
  if (signal.aborted) throw cancellationError();
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

// 此函数持有响应流；无论读取、写入或取消失败，都释放流锁。
async function writeBody(body: ReadableStream<Uint8Array>, file: FileHandle, info: ObjectInfo, signal: AbortSignal) {
  const reader = body.getReader();
  // 取消会结束本地读取；不让流源的异步取消阻塞句柄关闭和临时文件清理。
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
    if (error instanceof DownloadError) throw error;
    throw new DownloadError("对象读取或写入失败，请核对网络、输出目录权限和可用空间");
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function download(
  info: ObjectInfo, output: string, signal: AbortSignal, read: () => Promise<ReadableStream<Uint8Array>>,
) {
  // 调用方已按原始输入检查文件意图并解析相对路径。
  if (!localAbsolute(output) || output === parse(output).root) {
    throw new DownloadError("取回目标须为本机绝对新文件路径");
  }
  checkCancellation(signal);
  const existing = await lstat(output).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return undefined;
    checkCancellation(signal);
    throw new DownloadError("无法检查输出目标，请核对目录和权限");
  });
  checkCancellation(signal);
  if (existing) throw new DownloadError("目标已存在，请选择新的输出路径");

  let temp: string | undefined;
  let file: FileHandle | undefined;
  let failure: Error | undefined;
  let cleanupFailed = false;
  try {
    const candidate = join(dirname(output), `.jr-fetch-${randomUUID()}.tmp`);
    file = await open(candidate, "wx", 0o600).catch(() => {
      throw new DownloadError("无法创建取回临时文件，请核对输出目录是否存在、权限和可用空间");
    });
    temp = candidate;
    checkCancellation(signal);
    let body: ReadableStream<Uint8Array>;
    try {
      body = await read();
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new DownloadError("对象读取失败，请核对网络和存储权限");
    }
    await writeBody(body, file, info, signal);
    await file.close().catch(() => {
      throw new DownloadError("无法关闭取回临时文件，请检查输出目录");
    });
    file = undefined;
    checkCancellation(signal);
    try {
      // 一旦链接成功，目标已交付；此后不因取消删除目标。
      await link(temp, output);
    } catch (error) {
      if (hasCode(error, "EEXIST")) {
        throw new DownloadError("目标已存在，请选择新的输出路径");
      }
      throw new DownloadError("无法发布取回文件，请核对输出目录权限及文件系统是否支持硬链接");
    }
  } catch (error) {
    if (signal.aborted) failure = cancellationError();
    else if (error instanceof DownloadError || error instanceof StorageError) failure = error;
    else failure = new DownloadError("对象取回失败，请核对输出目录、权限和网络");
  } finally {
    if (file) try { await file.close(); } catch { cleanupFailed = true; }
    if (temp) try { await unlink(temp); } catch (error) {
      if (!hasCode(error, "ENOENT")) cleanupFailed = true;
    }
  }
  if (cleanupFailed) {
    if (failure) throw new DownloadError("对象未交付，临时文件清理失败；请检查输出目录");
    throw new DownloadError("对象已交付，但临时文件清理失败；请检查输出目录，勿直接重试到同一目标");
  }
  if (failure) throw failure;
  return { path: output, sha256: info.sha256, size: info.size };
}
