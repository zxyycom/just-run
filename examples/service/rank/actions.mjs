import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

// key 只属于默认导出的采集动作。同一轮切换策略时复用候选。
export const key = ({ round }) => round;

export default async function candidates({ round }, ctx) {
  const tool = join(import.meta.dirname, "sample.mjs");
  const { stdout } = await promisify(execFile)(process.execPath, [tool, String(round)], {
    signal: ctx.signal, timeout: 10_000, windowsHide: true,
  });
  return JSON.parse(stdout);
}

export async function choose({ from, by }, ctx) {
  return ctx.call(by, await ctx.get(from));
}
