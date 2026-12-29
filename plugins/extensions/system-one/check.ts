import { inspect } from "./src/inspect.ts";

export type Invocation = { input: unknown; via?: object; onAttempt?: object };
export type InputContext = { get(slot: object): Promise<unknown> };

// JR 校验求值后的材料；额外限制只读动作不能返回附件或整组材料。
export async function resolveInput(request: Invocation, ctx: InputContext) {
  const { input } = request;
  const multiple = Array.isArray(input);
  const parts: unknown[] = multiple ? input : [input];
  async function read(slot: object, index: number) {
    const text = await ctx.get(slot);
    if (typeof text !== "string") {
      const field = multiple ? "input[" + index + "]" : "input";
      throw new Error("System One：" + field + " 的上游动作须返回非空白文字");
    }
    return { index, text };
  }

  // 只为槽位启动异步读取，保留原槽位身份和材料顺序。
  const pending = [];
  for (const [index, part] of parts.entries()) {
    if (part && typeof part === "object" && !("file" in part)) pending.push(read(part, index));
  }
  if (!pending.length) return request;
  const resolved = parts.slice();
  for (const { index, text } of await Promise.all(pending)) resolved[index] = text;
  return { ...request, input: multiple ? resolved : resolved[0] };
}

export async function check(request: Invocation, ctx: InputContext) {
  return inspect(await resolveInput(request, ctx));
}
