import { createDepthGuard, createEvents, createResources, createRuntime, scheduleTime, type Runtime, type TriggerRecord } from "@just-run/runtime";
import { createLifecycle } from "@just-run/runtime/lifecycle";
import { openActions } from "@just-run/runtime/actions";
import { connectService, ServiceError } from "@just-run/runtime/service";
import { createHandoff } from "@just-run/runtime/handoff";
import { dataPlugins } from "@just-run/runtime/data";
import settings from "./address.json" with { type: "json" };

const guard = createDepthGuard();
const guardedNumber: number = guard(() => 5);
const guardedPromise: Promise<string> = guard(() => Promise.resolve("ok"));
if (guardedNumber !== 5 || await guardedPromise !== "ok") throw new Error("深度保护器未保留返回值");
// @ts-expect-error 同步返回值保留类型，不能退化为 any。
if (false) guard(() => 5).toUpperCase();

async function consume(jr: Runtime) {
  const result = await jr.call("count", "hello", { signal: AbortSignal.timeout(6000) });
  if (result !== 5) throw new Error("count：" + result);
}

const plugins = dataPlugins({ read: () => ({ object: "sample", revision: 1, value: 8 }) }, ["read"]);
const channel = createHandoff({ plugins, scope: "app", offer: ["value"] }, { scope: "app", accept: ["value"] });
try {
  const result = await channel.use(data => data.mode === "value" ? data.value : undefined);
  if (result !== 8) throw new Error("只读提供方未交付普通值");
} finally {
  await channel.close();
}

const resources = createResources({ memory: 3 });
const app = createLifecycle({
  cache: { uses: { memory: 2 }, create: () => new Map<string, number>(), stop(cache) { cache.clear(); } },
}, { resources });
const cache = await app.acquire("cache", { holder: "consumer" });
const direct = createRuntime({ resources, plugins: {
  count: {
    uses: { memory: 1 },
    default(text: string) {
      if (resources.usage().memory !== 3) throw new Error("实例与动作没有共享额度");
      return cache.value.set(text, text.length).get(text);
    },
  },
} });
// @ts-expect-error 不能同时指定共享环境和独立额度。
if (false) createRuntime({ resources, limits: {}, plugins: { count: () => 0 } });
// @ts-expect-error 动作入参必须是 JSON 值。
if (false) await direct.call("count", () => 5);
const declared = await openActions("./jr.yaml");
const named = await connectService({ instance: "desk" });
const remote = await connectService({ connect: settings.connect, tokenEnv: "JR_TEST_TOKEN" });
try {
  for (const jr of [direct, declared, remote, named]) await consume(jr);
  const bad = await remote.call("count", 42, { signal: AbortSignal.timeout(6000) }).catch((error: unknown) => error);
  if (!(bad instanceof ServiceError) || bad.statusCode !== 400 || bad.status !== "rejected") {
    throw new Error("服务输入校验失败未向调用方报告");
  }
  await cache.release();
  if (resources.usage().memory !== 2) throw new Error("空闲时只应保留实例占用");
} finally {
  await Promise.all([direct.close(), declared.close(), remote.close(), named.close()]);
  await app.close();
}
if (resources.usage().memory !== 0) throw new Error("关闭后仍有占用");

const fail = (error: unknown) => { throw error; };
const events = createEvents(fail);
const records: TriggerRecord[] = [];
events.subscribe("change", { source: "sample", object: "a" }, event => { records.push(event); });
await events.emit("sample", "a", 1);
events.close();
if (records[0]?.rule !== "change") throw new Error("事件没有传给订阅者");
const stop: () => void = scheduleTime({ at: Date.now() + 60_000 }, async record => { records.push(record); }, fail);
stop();
