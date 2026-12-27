import { readSlots, visitLocalInputs } from "@just-run/contracts/local-inputs";
import { object, type Json } from "@just-run/contracts/values";
import { expandUnscheduled } from "@just-run/dsl/tasks";
import { createChannel, endpoint, jobRequests, tokenFrom } from "./channel.ts";

export { checkId, jobPending } from "./channel.ts";

type Target = { connect: string; tokenEnv?: string; signal?: AbortSignal };

// 按值调用没有本地文件授权。只在可能含本地输入时查实际槽位；不改写请求或解释调度。
function checkInputs(request: Record<string, Json>, slots: Json) {
  const registry = readSlots(slots);
  const { schedule, ...body } = request;
  const { tasks } = expandUnscheduled(body, registry);
  visitLocalInputs(tasks, registry, ({ location }) => {
    throw new Error(location + "：本地输入需要 --inputs 授权和基准目录");
  });
  return request;
}

// 显式地址只探活已有服务，不能读取配置、按名称启动或传入本地文件。
export async function openRemote(options: Target) {
  if (!object(options) || !("connect" in options)
    || Object.keys(options).some(key => key !== "connect" && key !== "tokenEnv" && key !== "signal")) {
    throw new Error("需要显式 connect 地址");
  }
  const url = endpoint(options.connect);
  const channel = createChannel(url, { token: tokenFrom(options.tokenEnv), signal: options.signal });
  const health = await channel.health();
  const { submit, query, wait } = jobRequests(channel, health);
  return {
    target: url.origin, health, query, wait,
    submit(id: string, value: Json, signal?: AbortSignal) {
      return submit("regular", id, value, signal, checkInputs);
    },
  };
}
