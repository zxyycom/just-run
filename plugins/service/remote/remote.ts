import { object, type Json } from "@just-run/contracts/values";
import { createChannel, endpoint, jobRequests, tokenFrom } from "./channel.ts";

export { checkId, jobPending } from "./channel.ts";

type Target = { connect: string; tokenEnv?: string; signal?: AbortSignal };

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
      return submit("regular", id, value, signal);
    },
  };
}
