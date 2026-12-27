import { mkdtempDisposable, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint } from "@just-run/paths/fingerprint";
import { stdinBytes, type Stdin } from "./stream.ts";

export { claimStdin, stdinText, type Stdin } from "./stream.ts";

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
