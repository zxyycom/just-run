import { asJson } from "@just-run/contracts/json";
import { bindSettingsCallback as bindCallback, type CallSettingsAction } from "./callbacks.ts";
import { settingsRequests, type RunSettingsRequest } from "./requests.ts";
import { settings, sharedSettings, type SettingsContext } from "./settings.ts";

export type { CallSettingsAction, RunSettingsRequest, SettingsContext };
export { createProviderReader, type SettingsProviders } from "./providers.ts";
export { validateSettingsDeclaration } from "./declaration.ts";

// 即使没有执行端，也要识别和预检请求。只在实际取值时交出副本，隔离 first 缓存。
function requestSources(run?: RunSettingsRequest) {
  if (run !== undefined && typeof run !== "function") throw Error("设置请求需要有效的取值函数");
  return settingsRequests(async (request, root) => {
    if (run === undefined) throw Error("设置请求缺少执行端，请传入 RunSettingsRequest");
    const result = await run(structuredClone(request), root);
    try {
      return asJson(result, "设置请求结果");
    } catch {
      throw Error("设置请求结果必须是可保存的 JSON 数据");
    }
  });
}

export function createSettings(declaration: unknown, context: SettingsContext = {}, run?: RunSettingsRequest) {
  return settings(declaration, context, { sources: requestSources(run) });
}

export function createSharedSettings(declarations: readonly unknown[], context: SettingsContext = {}, run?: RunSettingsRequest) {
  return sharedSettings(declarations, context, requestSources(run));
}

export function bindSettingsCallback(
  selection: Parameters<typeof bindCallback>[0], context?: Parameters<typeof bindCallback>[1],
  call?: CallSettingsAction,
): ReturnType<typeof bindCallback> {
  if (call === undefined) return bindCallback(selection, context);
  if (typeof call !== "function") throw Error("回调需要有效的动作调用函数");
  return bindCallback(selection, context, async (...args) => {
    const result = await call(...args);
    if (!result.ok) return result;
    try {
      return { ok: true, value: asJson(result.value, "回调结果") };
    } catch {
      return { ok: false, code: "target-result" };
    }
  });
}
