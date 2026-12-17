import { checkName, moduleParts } from "./config.ts";
import type { Json, Registry } from "./model.ts";
import { createRuntime } from "./runtime.ts";

export function commandTarget(target: string, at: string) {
  if (target.startsWith("$")) {
    const action = target.slice(1);
    checkName(action, at);
    return { kind: "action", action } as const;
  }
  const { path, member } = moduleParts(target, at);
  if (!/^https?:/i.test(path)) {
    if (!member && /\.ya?ml$/i.test(path)) return { kind: "request", path } as const;
    if (/\.[cm]?[jt]s$/i.test(path)) return { kind: "module", path, member: member ?? "default" } as const;
  }
  throw new Error(at + "：需要本地 JS/TS 函数、$动作或 YAML 组合请求");
}

export async function runAction(action: string, input: Json, registry: Registry) {
  const task = { id: "default", action, input, sources: {} };
  const [row] = await createRuntime(registry).run([task], action);
  return row.result;
}
