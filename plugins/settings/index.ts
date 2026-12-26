import { bindSettingsCallback as bindCallback, type CallSettingsAction } from "./callbacks.ts";
import { settingsRequests, type RunSettingsRequest } from "./requests.ts";
import { settings, sharedSettings, type SettingsContext } from "./settings.ts";

export type { CallSettingsAction, RunSettingsRequest, SettingsContext };
export { createProviderReader, type SettingsProviders } from "./providers.ts";
export { validateSettingsDeclaration } from "./declaration.ts";

// 只有调用方选择这个入口，且所选字段确实需要计算时，才装配全局动作。
const runRequest: RunSettingsRequest = async (request, jrHome) => {
  const { runSettingsRequest } = await import("./global.ts");
  return runSettingsRequest(request, jrHome);
};

const callAction: CallSettingsAction = async (...args) => {
  let actions;
  try {
    actions = await import("./global.ts");
  } catch {
    return { ok: false, code: "configuration" };
  }
  return actions.callSettingsAction(...args);
};

export function createSettings(declaration: unknown, context: SettingsContext = {}, run = runRequest) {
  return settings(declaration, context, { sources: settingsRequests(run) });
}

export function createSharedSettings(declarations: readonly unknown[], context: SettingsContext = {}, run = runRequest) {
  return sharedSettings(declarations, context, settingsRequests(run));
}

export function bindSettingsCallback(
  selection: Parameters<typeof bindCallback>[0], context?: Parameters<typeof bindCallback>[1],
  call = callAction,
): ReturnType<typeof bindCallback> {
  return bindCallback(selection, context, call);
}
