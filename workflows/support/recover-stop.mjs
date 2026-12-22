import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

export const key = input => input.id;

export default async function run({ id }, ctx) {
  if (id === "running") await ctx.save("remote");
  appendFileSync(join(process.env.JR_HOME, "calls"), id + "\n");
  if (id === "running" && !ctx.signal.aborted) await once(ctx.signal, "abort");
  ctx.signal.throwIfAborted();
  return id;
}
