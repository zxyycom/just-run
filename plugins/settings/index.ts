import * as explicit from "./explicit.ts";
import { bindSettingsCallback as bindCallback, type CallSettingsAction } from "./callbacks.ts";
import { settingsRequests, type RunSettingsRequest } from "./requests.ts";
import { settings, sharedSettings } from "./settings.ts";

export {
  createProviderReader, validateSettingsDeclaration,
  type CallSettingsAction, type RunSettingsRequest, type SettingsContext, type SettingsProviders,
} from "./explicit.ts";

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

// JR 执行端已隔离并校验 JSON；只有外部执行端需要在交接处另建快照。
export const createSettings: typeof explicit.createSettings = (declaration, context = {}, run) => {
  if (run !== undefined) return explicit.createSettings(declaration, context, run);
  return settings(declaration, context, { sources: settingsRequests(runRequest) });
};

export const createSharedSettings: typeof explicit.createSharedSettings = (declarations, context = {}, run) => {
  if (run !== undefined) return explicit.createSharedSettings(declarations, context, run);
  return sharedSettings(declarations, context, settingsRequests(runRequest));
};

export const bindSettingsCallback: typeof explicit.bindSettingsCallback = (selection, context, call) => {
  if (call !== undefined) return explicit.bindSettingsCallback(selection, context, call);
  return bindCallback(selection, context, callAction);
};
