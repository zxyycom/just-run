import { object } from "@just-run/contracts/values";

// 仅服务的动作绑定、接入目标和规则授权把旧 project 解释为清单路径。
// 候选索引只判别种类，选用时才校验，避免坏候选阻断其他原单的恢复。
export function hasManifest(input: unknown) {
  return object(input) && (Object.hasOwn(input, "manifest") || Object.hasOwn(input, "project"));
}

export function manifestInput(input: unknown, at: string): Record<string, unknown> {
  if (!object(input)) throw new Error(at + "：需要对象");
  if (!Object.hasOwn(input, "project")) return input;
  if (Object.hasOwn(input, "manifest")) throw new Error(at + "：manifest 与旧字段 project 不能同时指定");
  const { project, ...rest } = input;
  return { ...rest, manifest: project };
}
