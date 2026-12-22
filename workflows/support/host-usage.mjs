import { appendFileSync } from "node:fs";

const record = text => appendFileSync(new URL("calls", import.meta.url), text + ";");

export default async function render(id, ctx) {
  record("start:" + id);
  await ctx.save(id);
  return resume(id, ctx);
}

export async function resume(id, ctx) {
  const requestId = "usage-" + id;
  try {
    await ctx.requestUsage({ cpu: 1, gpu: 1 }, { id: requestId, timeoutMs: 60_000 });
  } catch (error) {
    if (error?.code === "cancelled" || error?.code === "exceeded") return error.code;
    throw error;
  }
  record("grant:" + id);
  return ctx.cancelUsage(requestId);
}

export const other = () => "ok";
export const unit = () => "ran";
