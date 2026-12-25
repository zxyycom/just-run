import { mkdtempDisposable, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addAbortSignal, type Readable } from "node:stream";
import { fingerprint } from "../../packages/runtime/io/fingerprint.ts";

// 只由调用端提供流。先登记整批用途，再打开；即使读到 EOF 也不能转给下一位。
export type Stdin = { open: () => Readable; owner?: string };

export function claimStdin(stdin: Stdin | undefined, at: string) {
  if (!stdin) throw new Error(at + "：调用方没有提供标准输入");
  if (stdin.owner !== undefined) throw new Error(at + " 与 " + stdin.owner + " 重复使用标准输入");
  stdin.owner = at;
  return stdin;
}

// Readable 也可能产生字符串或对象。摘要、字节数与暂存内容必须来自同一份字节。
async function* stdinBytes(stdin: Stdin, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted();
    const source = stdin.open();
    const chunks: AsyncIterable<unknown> = signal ? addAbortSignal(signal, source) : source;
    for await (const part of chunks) {
      if (part instanceof Uint8Array) yield part;
      else if (typeof part === "string") yield Buffer.from(part);
      else throw new Error("输入流需要字节或文本");
    }
  } catch {
    signal?.throwIfAborted();
    throw new Error(stdin.owner + "：读取标准输入失败");
  }
}

export async function stdinText(stdin: Stdin, limit?: number) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  function decode(chunk?: Uint8Array) {
    try {
      return decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      throw new Error(stdin.owner + "：标准输入不是有效的 UTF-8 文本");
    }
  }
  let bytes = 0;
  let text = "";
  for await (const chunk of stdinBytes(stdin)) {
    bytes += chunk.byteLength;
    if (limit !== undefined && bytes > limit) throw new Error(stdin.owner + "：标准输入超过 " + limit / 1024 ** 2 + " MiB");
    text += decode(chunk);
  }
  return text + decode();
}

// 路径只在 consume 完成前有效。二进制不用 UTF-8 或 JSON 中转；落盘时同时算补件摘要。
export async function withStdinFile<T>(
  stdin: Stdin, consume: (path: string, ref: { sha256: string; size: number }) => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-stdin-")).catch(() => {
    signal?.throwIfAborted();
    throw new Error(stdin.owner + "：无法创建标准输入暂存目录");
  });
  const path = join(dir.path, "input");
  let ref;
  try {
    signal?.throwIfAborted();
    await using output = await open(path, "wx", 0o600);
    ref = await fingerprint(stdinBytes(stdin, signal), output);
  } catch {
    signal?.throwIfAborted();
    throw new Error(stdin.owner + "：标准输入读取或暂存失败");
  }
  signal?.throwIfAborted();
  return await consume(path, ref);
}
