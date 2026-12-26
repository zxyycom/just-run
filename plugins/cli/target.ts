import type { CliContext, Json, Quotas, Registry } from "@just-run/contracts";
export { commandTarget } from "./command-target.ts";

export async function runAction(action: string, input: Json, registry: Registry, limits?: Quotas, cli?: CliContext) {
  const { executeAction } = await import("@just-run/execution");
  return executeAction({ registry, limits }, action, input, cli);
}
