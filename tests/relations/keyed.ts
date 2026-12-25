import type { Context, Json } from "../../packages/runtime/core/model.ts";
import { keys } from "../support/trace.ts";
export { default, resume } from "./job.ts";

export function key(input: { id: string; from: Json }, ctx: Context) {
  keys.push(input.id);
  return ctx.get(input.from);
}
