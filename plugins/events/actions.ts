import type { Context } from "@just-run/contracts";
import type { Json } from "@just-run/contracts/values";
import * as service from "@just-run/service/client";

export function subscribe(input: service.Subscription, ctx: Context) {
  return service.subscribe(input, ctx.signal);
}

export function unsubscribe(input: service.ActionTarget & { name: string }, ctx: Context) {
  return service.unsubscribe(input, ctx.signal);
}

export async function observe(input: service.EventReport & { value: Json }, ctx: Context) {
  return service.observe(input, await ctx.get(input.value), ctx.signal);
}

export function emit(input: service.EventReport, ctx: Context) {
  return service.emit(input, ctx.signal);
}
