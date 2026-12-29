import { createSettings, type RunSettingsRequest } from "@just-run/settings/explicit";
import { checkActive, queryStatus, timedSignal } from "./gateway.ts";
import { magpiePaths, missingExecutor } from "./settings.ts";

export async function status({ signal, run = missingExecutor }: { signal?: AbortSignal; run?: RunSettingsRequest } = {}) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Magpie：signal 必须是 AbortSignal");
  if (typeof run !== "function") throw new TypeError("Magpie：run 必须是设置取值函数");
  const querySignal = timedSignal(signal);
  const paths = magpiePaths(createSettings, async (request, jrHome) => {
    // 高层请求可以省略 gateway；取消后不能再启动下一层的取值动作。
    checkActive(querySignal, "读取实例");
    const value = await run(request, jrHome);
    checkActive(querySignal, "读取实例");
    return value;
  });
  return queryStatus(querySignal, paths);
}
