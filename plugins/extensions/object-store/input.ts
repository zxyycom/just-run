import type { Context, Json } from "../../contracts/model.ts";
import { checkCount, type Limits } from "./limits.ts";

export type Action = Pick<Context, "signal" | "get">;

// 已知位置数时先查限额，避免超限批次仍逐项调用只读动作。
// 整个数组来自只读动作时，返回值直接作为数据交给清单校验。
export async function originalsInput(files: Json, ctx: Action, limits: Limits) {
  ctx.signal.throwIfAborted();
  if (!Array.isArray(files)) return { files: await ctx.get(files) };
  checkCount(files.length, limits);
  const entries: Json[] = [];
  for (const file of files) {
    ctx.signal.throwIfAborted();
    entries.push(await ctx.get(file));
  }
  return { files: entries };
}
