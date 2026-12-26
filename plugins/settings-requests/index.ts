import {
  bindSettingsCallback as bindCallback, createSettings as create, createSharedSettings as createShared,
  type CallSettingsAction, type RunSettingsRequest, type SettingsContext,
} from "@just-run/settings";

export { createProviderReader, validateSettingsDeclaration, type SettingsProviders } from "@just-run/settings";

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

export function createSettings(declaration: unknown, context?: SettingsContext): ReturnType<typeof create> {
  return create(declaration, context, runRequest);
}

export function createSharedSettings(declarations: readonly unknown[], context?: SettingsContext): ReturnType<typeof createShared> {
  return createShared(declarations, context, runRequest);
}

export function bindSettingsCallback(
  selection: Parameters<typeof bindCallback>[0], context?: Parameters<typeof bindCallback>[1],
): ReturnType<typeof bindCallback> {
  return bindCallback(selection, context, callAction);
}
