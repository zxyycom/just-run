import { child, object, type Json } from "@just-run/contracts/values";
import { inputPaths, nested } from "@just-run/contracts/slots";
import { expandUnscheduled } from "@just-run/dsl/tasks";
import { createChannel, endpoint, jobRequests, tokenFrom } from "./channel.ts";

export { checkId, jobPending } from "./channel.ts";

type Target = { connect: string; tokenEnv?: string; signal?: AbortSignal };

// 按值调用没有本地文件授权。只在可能含本地输入时查实际槽位；不改写请求或解释调度。
function checkInputs(request: Record<string, Json>, slots: Json, invalid: (message: string) => Error) {
  if (!object(slots)) throw invalid("调度器未提供调用槽");
  const registry = new Map<string, { slots: string[]; opaque?: string[] }>();
  for (const [name, entry] of Object.entries(slots)) {
    const at = "调用槽 " + name;
    try {
      if (Array.isArray(entry)) registry.set(name, { slots: inputPaths(entry, at) });
      else {
        if (!object(entry) || Object.keys(entry).some(key => key !== "slots" && key !== "opaque")) {
          throw new Error(at + "：需要槽位数组或 slots、opaque 声明");
        }
        registry.set(name, { slots: inputPaths(entry.slots, at), opaque: inputPaths(entry.opaque, at + ".opaque") });
      }
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : at + " 无效");
    }
  }
  function check(action: string, input: Json, at: string) {
    const binding = registry.get(action);
    if (!binding) throw new Error(at + "：服务未绑定该实例，无法确认输入槽位");
    const calls = nested(binding, input);
    const paths = new Set(Array.from(calls.values(), call => call.path));
    for (const call of calls.values()) {
      // 父子槽重叠时，调用边界内只按子动作的声明解释。
      let parent = call.path.lastIndexOf("/");
      while (parent > 0 && !paths.has(call.path.slice(0, parent))) parent = call.path.lastIndexOf("/", parent - 1);
      if (parent > 0) continue;
      const location = child(at + call.path, "$" + call.action);
      if (call.action === "file" || call.action === "eagle" || call.action === "library") {
        throw new Error(location + "：本地输入需要 --inputs 授权和基准目录");
      }
      check(call.action, call.input, location);
    }
  }
  const { schedule, ...body } = request;
  for (const task of expandUnscheduled(body, registry).tasks) check(task.action, task.input, task.id + " $" + task.action);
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
      return submit("regular", id, value, signal, (request, slots, response) =>
        checkInputs(request, slots, message => channel.protocolError(response, message)));
    },
  };
}
