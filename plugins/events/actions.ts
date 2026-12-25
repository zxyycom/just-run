import { openClient } from "../just-run/service/client.ts";
import type { Context, Json } from "../../packages/runtime/core/model.ts";

type Destination = { connect?: string; config?: string; tokenEnv?: string };
type Event = Destination & { source: string; object: string; sequence: number };
type Subscription = Destination & { name: string; actions: string[]; objects: string[]; when: Json; request: Json };

async function send(target: Destination, signal: AbortSignal, operation: string, data: Json) {
  const { config, connect, tokenEnv } = target;
  const client = await openClient({ config, connect, tokenEnv, signal });
  await client.manage(operation, data);
}

export async function subscribe(input: Subscription, ctx: Context) {
  const { name, actions, objects, when, request } = input;
  await send(input, ctx.signal, "subscribe", { name, actions, objects, when, request });
  return { id: name };
}

export async function unsubscribe(input: Destination & { name: string }, ctx: Context) {
  await send(input, ctx.signal, "unsubscribe", { name: input.name });
  return { id: input.name };
}

export async function observe(input: Event & { value: Json }, ctx: Context) {
  const { source, object, sequence } = input;
  const value = await ctx.get(input.value);
  await send(input, ctx.signal, "observe", { source, object, sequence, value });
  return { accepted: true };
}

export async function emit(input: Event, ctx: Context) {
  const { source, object, sequence } = input;
  await send(input, ctx.signal, "event", { source, object, sequence });
  return { accepted: true };
}
