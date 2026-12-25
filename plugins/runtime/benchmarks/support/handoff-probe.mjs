import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import check from "../../../../examples/video-size/tools/check.mjs";

const streams = ([width]) => ({ streams: [{ width: Number(width) }] });

// 在提供端记实参，不能拿消费方发出了几次请求代替真实执行次数。
export default function probe(input, ctx) {
  appendFileSync(process.env.JR_HANDOFF_LOG, JSON.stringify([ctx.action, input]) + "\n");
  return streams(input);
}

export const payload = size => "x".repeat(size);

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "native") {
    console.log(JSON.stringify(probe(args, { action: "external" })));
  } else if (mode === "noop" || mode === "check") {
    // 两组都用逐行 JSON；空操作返回同大小的固定答案，完整组执行示例判断。
    const lines = createInterface({ input: process.stdin });
    let calls = 0, probes = 0;
    const ctx = { call(input) { probes++; return streams(input); } };
    console.log(JSON.stringify({ ready: true, rss: process.memoryUsage.rss() }));
    for await (const line of lines) {
      const input = JSON.parse(line);
      const result = mode === "noop" ? { width: 1920, meetsMinimum: true } : await check(input, ctx);
      calls++;
      console.log(JSON.stringify(result));
    }
    console.log(JSON.stringify({ calls, probes }));
  } else {
    throw new Error("需要 native、noop 或 check");
  }
}
