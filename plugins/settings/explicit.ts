import { asJson } from "@just-run/contracts/json";
import { object } from "@just-run/contracts/values";
import { bindSettingsCallback as bindCallback, isActionErrorCode, type CallSettingsAction } from "./callbacks.ts";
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
  return bindCallback(selection, context, async (action, input, jrHome, signal) => {
    const result: unknown = await call(action, input, jrHome, signal);
    signal?.throwIfAborted();
    try {
      if (object(result)) {
        const { ok } = result;
        if (ok === true) return { ok, value: asJson(result.value, "回调结果") };
        if (ok === false) {
          const { code } = result;
          if (isActionErrorCode(code)) return { ok, code };
        }
      }
    } catch {
      // 读取结果失败时也不能把底层异常或返回内容交给调用方。
    }
    return { ok: false, code: "target-result" };
  });
}
