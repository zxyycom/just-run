import { createSettings, type RunSettingsRequest } from "@just-run/settings/explicit";
import { queryStatus, timedSignal } from "./gateway.ts";
import { magpiePaths, missingExecutor } from "./settings.ts";

export function status({ signal, run = missingExecutor }: { signal?: AbortSignal; run?: RunSettingsRequest } = {}) {
  return queryStatus(timedSignal(signal), magpiePaths(createSettings, run));
}
