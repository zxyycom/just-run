import { appendFileSync } from "node:fs";
import { once } from "node:events";

const sent = value => appendFileSync(new URL("sent", import.meta.url), value + ";");

export default async function submit({ id, pages }, ctx) {
  sent("发" + id);
  if (!pages) return "已完成";
  let progress;
  for (const page of pages) {
    progress = { order: 17, page };
    await ctx.save(progress);
  }
  process.emit("jr-persistence-saved", progress);
  if (!ctx.signal.aborted) await once(ctx.signal, "abort");
  ctx.signal.throwIfAborted();
}

export function resume({ order, page }) {
  sent("查" + order + "/" + page);
  return order;
}
