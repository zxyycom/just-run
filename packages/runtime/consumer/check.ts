import { createEvents, createRuntime, scheduleTime, type Runtime, type TriggerRecord } from "@just-run/runtime";
import { openProject } from "@just-run/runtime/project";
import { connectService, ServiceError } from "@just-run/runtime/service";
import { createHandoff } from "@just-run/runtime/handoff";
import { dataPlugins } from "@just-run/runtime/data";
import settings from "./address.json" with { type: "json" };

async function consume(jr: Runtime) {
  const result = await jr.call("count", "hello");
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

const direct = createRuntime({ plugins: { count: (text: string) => text.length } });
// @ts-expect-error 动作入参必须是 JSON 值。
if (false) await direct.call("count", () => 5);
const project = await openProject("./jr.yaml");
const named = await connectService({ instance: "desk" });
const remote = await connectService({ connect: settings.connect, tokenEnv: "JR_TEST_TOKEN" });
try {
  for (const jr of [direct, project, remote, named]) await consume(jr);
  const bad = await remote.call("count", 42).catch((error: unknown) => error);
  if (!(bad instanceof ServiceError) || bad.statusCode !== 400 || bad.status !== "rejected") {
    throw new Error("服务输入校验失败未向调用方报告");
  }
} finally {
  await Promise.all([direct.close(), project.close(), remote.close(), named.close()]);
}

const fail = (error: unknown) => { throw error; };
const events = createEvents(fail);
const records: TriggerRecord[] = [];
events.subscribe("change", { source: "sample", object: "a" }, event => { records.push(event); });
await events.emit("sample", "a", 1);
events.close();
if (records[0]?.rule !== "change") throw new Error("事件没有传给订阅者");
const stop: () => void = scheduleTime({ at: Date.now() + 60_000 }, async record => { records.push(record); }, fail);
stop();
