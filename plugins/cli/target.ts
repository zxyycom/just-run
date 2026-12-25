import { checkName, moduleParts } from "../project/config.ts";
import { executeAction } from "../../packages/runtime/core/entrypoints.ts";
import type { CliContext, Json, Quotas, Registry } from "../../packages/runtime/core/model.ts";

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

export function runAction(action: string, input: Json, registry: Registry, limits?: Quotas, cli?: CliContext) {
  return executeAction({ registry, limits }, action, input, cli);
}
