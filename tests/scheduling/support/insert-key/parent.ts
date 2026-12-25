import type { Context, Json } from "../../../../packages/runtime/core/model.ts";
import { keys, runs } from "./trace.ts";

type Input = { id: string; from: Json };

export async function key({ id, from }: Input, ctx: Context) {
  const value = await ctx.get(from);
  // 允许重复求键；不能用探针异常替宿主拦住父业务重发。
  keys.set(id, value);
  return value;
}

export default async function parent({ id }: Input, ctx: Context) {
  runs.push(id);
  if (id === "P") {
    await ctx.save("prior");
    throw new Error("同键父业务已受理，无 resume");
  }
  return "parent-result";
}

export function old() {
  runs.push("A");
  return "old-result";
}
