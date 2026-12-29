import { inspect } from "./src/inspect.ts";

export type Invocation = { input: unknown; via?: object; onAttempt?: object };
export type InputContext = { get(slot: object): Promise<unknown> };

// JR 校验求值后的材料；额外限制只读动作不能返回附件或整组材料。
export async function resolveInput(request: Invocation, ctx: InputContext) {
  async function read(part: unknown) {
    if (!part || typeof part !== "object" || "file" in part) return part;
    const value = await ctx.get(part);
    if (typeof value !== "string") throw new Error("System One：上游动作须返回非空白文字");
    return value;
  }
  const { input } = request;
  const resolved = Array.isArray(input) ? await Promise.all(input.map(read)) : await read(input);
  return { ...request, input: resolved };
}

export async function check(request: Invocation, ctx: InputContext) {
  return inspect(await resolveInput(request, ctx));
}
