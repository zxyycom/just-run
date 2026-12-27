import type { Context } from "@just-run/contracts";
import type { Json } from "@just-run/contracts/values";
import * as service from "@just-run/service/client";

export function subscribe(input: service.Subscription, ctx: Pick<Context, "signal">) {
  return service.subscribe(input, ctx.signal);
}

export function unsubscribe(input: service.ActionTarget & { name: string }, ctx: Pick<Context, "signal">) {
  return service.unsubscribe(input, ctx.signal);
}

export async function observe(input: service.EventReport & { value: Json }, ctx: Pick<Context, "signal" | "get">) {
  ctx.signal.throwIfAborted();
  const value = await ctx.get(input.value);
  return service.observe(input, value, ctx.signal);
}

export function emit(input: service.EventReport, ctx: Pick<Context, "signal">) {
  return service.emit(input, ctx.signal);
}
