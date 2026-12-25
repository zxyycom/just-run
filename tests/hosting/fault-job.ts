import type { Context, FaultReason } from "../../packages/runtime/core/model.ts";
import { signal, step } from "../support/trace.ts";

export type Job = { id: string; name?: string; reason?: FaultReason; outcome?: "accepted" | "uncertain" };

export default async function run(input: Job, ctx: Context, event = "waiting:") {
  const { id, name = "site", reason = null, outcome } = input;
  if (ctx.faults.stopped(name)) {
    await ctx.save(input);
    signal(event + id).resolve();
  }
  await ctx.faults.wait(name, ctx.signal);
  await step(id); // 记录合成外发；测试可在此扣住回包。
  if (outcome === "accepted") {
    await ctx.save("order-17");
    throw new Error("原单结果待查");
  }
  ctx.faults.observe(name, reason);
  if (outcome === "uncertain") {
    await ctx.save("uncertain");
    throw new Error("受理不明");
  }
  if (reason) ctx.fail("已确认拒单");
  return id;
}

export function resume(progress: Job | string, ctx: Context) {
  if (typeof progress !== "string") return run(progress, ctx, "resumed:");
  if (progress === "uncertain") throw new Error("受理仍不明");
  return progress;
}
