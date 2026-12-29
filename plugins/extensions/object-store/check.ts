import type { Json } from "../../contracts/model.ts";
import { originalsInput, type Action } from "./input.ts";
import { environmentLimits } from "./limits.ts";
import { checkBatch } from "./originals.ts";
import { environmentFiles } from "./paths.ts";

export async function check(input: { files: Json }, ctx: Action) {
  ctx.signal.throwIfAborted();
  const limits = environmentLimits(process.env);
  const manifest = await originalsInput(input.files, ctx, limits);
  return checkBatch(manifest, environmentFiles(process.env), ctx.signal, limits);
}
