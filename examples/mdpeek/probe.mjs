import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

// mdpeek 提供 --probe JSON 协议，直接使用同版发行命令，不重写遍历与计量。
export default async function probe(input, ctx) {
  const { file, depth } = await ctx.get(input?.source) ?? {};
  if (typeof file !== "string" || !file || !Number.isSafeInteger(depth) || depth < 0) {
    throw new Error("mdpeek：source 需要文件名 file 和非负整数 depth");
  }
  const entry = join(import.meta.dirname, "mdpeek.mjs");
  const { stdout } = await promisify(execFile)(process.execPath, [entry, "--probe", String(depth), "--", file],
    { signal: ctx.signal, windowsHide: true }).catch(cause => {
      ctx.signal.throwIfAborted();
      throw new Error("mdpeek：探测失败，请检查文件与同版命令，退出码 " + (cause.code ?? "未知"), { cause });
    });
  let layers;
  try {
    layers = JSON.parse(stdout);
  } catch (cause) {
    throw new Error("mdpeek：--probe 未返回有效 JSON", { cause });
  }
  if (!Array.isArray(layers) || !layers.length ||
      layers.some(row => !Number.isSafeInteger(row?.depth) || !Number.isSafeInteger(row?.links))) {
    throw new Error("mdpeek：--probe 需要包含 depth 和 links 的分层统计");
  }
  return layers;
}
