import type { LocalRuntime } from "@just-run/contracts";
import { openSession } from "@just-run/execution/session";
import { bindPlugins, type Actions } from "./bindings.ts";

export type { Context, Json, LocalRuntime, Quotas, Runtime } from "@just-run/contracts";
export type { Action } from "./bindings.ts";
export { createDepthGuard } from "@just-run/execution/depth";

export function createRuntime(options: { plugins: Actions }): LocalRuntime {
  if ("limits" in options || "resources" in options) throw new Error("请从 @just-run/runtime 选择资源调度");
  return openSession(bindPlugins(options.plugins));
}
