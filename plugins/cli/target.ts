import { executeAction } from "@just-run/execution";
import type { CliContext, Json, Quotas, Registry } from "@just-run/contracts";
export { commandTarget } from "./command-target.ts";

export function runAction(action: string, input: Json, registry: Registry, limits?: Quotas, cli?: CliContext) {
  return executeAction({ registry, limits }, action, input, cli);
}
