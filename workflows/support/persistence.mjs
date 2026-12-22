import { appendFileSync } from "node:fs";
import { once } from "node:events";

const sent = value => appendFileSync(new URL("sent", import.meta.url), value + ";");

export default async function submit(value, ctx) {
  sent("发" + value);
  if (value !== "b") return "已完成";
  await ctx.save({ order: 17, page: 1 });
  await ctx.save({ order: 17, page: 2 });
  process.emit("jr-persistence-saved");
  if (!ctx.signal.aborted) await once(ctx.signal, "abort");
  ctx.signal.throwIfAborted();
}

export function resume({ order, page }) {
  sent("查" + order + "/" + page);
  return order;
}
