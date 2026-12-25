import { addAbortListener, once } from "node:events";
import { object, type Context } from "../../../../packages/runtime/core/model.ts";
import { broken, gate, run, starts } from "./trace.ts";

export { run };

export const next = (id: string) => run("new:" + id);

export function ready(interrupt: boolean) {
  (interrupt ? broken : gate).resolve();
  return true;
}

export default async function dynamic(id: string, ctx: Context) {
  starts.push(id);
  await ctx.save(id);
  return execute(id, ctx);
}

export async function resume(id: string, ctx: Context) {
  if (id === "broken" || id === "F2") {
    const pending = id === "broken" ? broken : gate;
    const interrupted = Promise.withResolvers<void>();
    using listener = addAbortListener(ctx.signal, () => interrupted.resolve());
    await Promise.race([pending.promise, interrupted.promise]);
    ctx.signal.throwIfAborted();
    if (id === "broken") throw new Error("原申请未接回");
  }
  return execute(id, ctx);
}

async function execute(id: string, ctx: Context) {
  try {
    await ctx.requestUsage({ gpu: 1 }, { id: "wait:" + id, timeoutMs: 60_000 });
  } catch (error) {
    if (object(error) && error.code === "cancelled") return "withdrawn";
    throw error;
  }
  if (id === "current") {
    if (!ctx.signal.aborted) await once(ctx.signal, "abort");
    ctx.signal.throwIfAborted();
  }
  return run(id);
}

// 模拟外部执行已确认取消，允许宿主归还 current 持有的 GPU。
export function cancel() {}
