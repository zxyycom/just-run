import { object, type Context, type Json } from "../../../../packages/runtime/core/model.ts";
import { events, finish } from "./trace.ts";

export async function root(input: { child: Json }, ctx: Context) {
  const [result] = await Promise.all([
    ctx.call(input.child),
    ctx.requestUsage({ gpu: 1 }, { id: "root-gpu" }),
  ]);
  return result;
}

export async function child(release: boolean, ctx: Context) {
  if (release && !ctx.setUsage({}).ok) throw new Error("归还 CPU 失败");
  await ctx.requestUsage({ cpu: 1, gpu: 1 }, { id: "child-gpu" });
  return "finished";
}

export const urgent = () => "inserted";

export async function interrupted() {
  events.push("urgent");
  await finish.promise;
  return "B";
}

export async function old(_: Json, ctx: Context) {
  try {
    await ctx.requestUsage({ gpu: 1 }, { id: "gpu" });
  } catch (error) {
    if (!object(error) || error.code !== "cancelled") throw error;
  }
  while (!ctx.setUsage({ cpu: 1 }).ok) {
    events.push("denied");
    await ctx.wait();
  }
  events.push("granted");
  return "A";
}
