import { isDeepStrictEqual } from "node:util";
import { validate } from "@just-run/contracts/bindings";
import type { Json } from "@just-run/contracts";
import { actionEntries } from "@just-run/declarations/resolution";
import type { ActionSource } from "@just-run/declarations/manifest";
import { samples } from "@just-run/declarations/details";
import { createLoader } from "./requests.ts";
import { executeAction } from "@just-run/execution";

// 仅供受信、隔离的验收调用。预期单独给出，不能从示例对象的业务字段提取。
export async function verifyActionExample(
  project: ActionSource, { action, index, expected }: { action: string; index: number; expected: Json },
) {
  const at = project.file + " action." + action + ".examples[" + index + "]";
  const entries = await actionEntries(project, undefined, action);
  const entry = entries.find(item => item.kind === "action" && item.name === action);
  if (entry?.kind !== "action") throw new Error(at + "：找不到公开动作");
  const input = samples(entry).examples?.[index];
  if (input === undefined) throw new Error(at + "：找不到示例，序号从 0 开始");
  validate(entry, "resultSchema", expected, at + ".expected");
  try {
    const result = await executeAction({ load: createLoader(project), limits: project.limits }, action, input);
    if (!isDeepStrictEqual(result, expected)) throw new Error("expected 与实际结果不符");
    return result;
  } catch (cause) {
    throw new Error(at + "：" + (cause instanceof Error ? cause.message : "示例执行失败"), { cause });
  }
}
