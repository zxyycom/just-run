import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

// mdpeek 提供 --probe JSON 协议，直接使用同版发行命令，不重写遍历与计量。
export default async function probe({ source }, ctx) {
  const { file, depth } = await ctx.get(source) ?? {};
  if (typeof file !== "string" || !file || !Number.isSafeInteger(depth) || depth < 0) {
    throw new Error("mdpeek：source 需要文件名 file 和非负整数 depth");
  }
  const entry = join(import.meta.dirname, "mdpeek.mjs");
  const { stdout } = await promisify(execFile)(process.execPath, [entry, "--probe", String(depth), "--", file],
    { signal: ctx.signal, windowsHide: true });
  return JSON.parse(stdout);
}
