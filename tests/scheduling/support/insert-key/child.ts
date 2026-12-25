import type { Context } from "../../../../packages/runtime/core/model.ts";
import { runs } from "./trace.ts";

export const key = (id: string) => id;

export default async function child(id: string, ctx: Context) {
  runs.push("child:" + id);
  await ctx.save("ticket:" + id);
  throw new Error("子调用已受理，回包中断");
}

export function resume(ticket: string) {
  runs.push("resume:" + ticket);
  return "lookup";
}
