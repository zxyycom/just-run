import { once } from "node:events";
import { object, type Context, type Json } from "../../packages/runtime/core/model.ts";
import { failures, signal, step } from "../support/trace.ts";

export default async function run(input: Json, ctx: Context) {
  if (!object(input) || typeof input.id !== "string") throw new Error("需要项名");
  const { id } = input;
  if (id === "remote" || id === "stop") await ctx.save("ticket-" + id);
  if (await step(id) === "fail") {
    failures.push(id);
    ctx.fail("模拟推理失败");
  }
  if (id === "remote") throw new Error("已受理，回包中断");
  if (id === "work") {
    const first = ctx.setUsage({ gpu: 1 });
    if (first.ok || !first.paused) ctx.fail("首次申请应遇到 GPU 暂停");
    const ready = ctx.wait();
    signal("waiting").resolve();
    await ready;
    if (!ctx.setUsage({ gpu: 1 }).ok) ctx.fail("恢复 GPU 后重试仍未获配");
  }
  if (id === "stop") {
    if (!ctx.signal.aborted) await once(ctx.signal, "abort");
    ctx.signal.throwIfAborted();
  }
  return input;
}

export async function resume(ticket: Json) {
  await step("resume:" + ticket);
  return "confirmed:" + ticket;
}

export async function cancel(ticket: Json) {
  if (await step("cancel:" + ticket) === "fail") {
    failures.push("cancel:" + ticket);
    throw new Error("未收到取消确认");
  }
}
