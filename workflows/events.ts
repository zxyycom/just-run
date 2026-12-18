// node workflows/events.ts [完整交付目录]。同一份合成观测分别走进程内订阅和受限回环客户端。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import { createEvents } from "../plugins/events/index.ts";
import { after, scheduleTime } from "../plugins/time/index.ts";
import { connect } from "../src/client.ts";
import { object, type Json } from "../src/model.ts";
import { loadProject } from "../src/project.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";
import { serve } from "../src/server.ts";

const values = [20, 19, 18, 29, 12, 30, 20, 17, 16];
const outputs: number[] = [];
function failed(error: unknown): never { throw error; }
const app = createEvents(failed);
const key = { source: "balance", object: "account" };
const id = app.subscribe("warn", { ...key, below: 20, reset: 30 }, record => { outputs.push(record.value!); });
for (const [i, value] of values.entries()) await app.observe(key.source, key.object, i, value);
assert.deepEqual(outputs, [19, 17]);
assert(app.unsubscribe(id));
await app.observe(key.source, key.object, 10, 30);
await app.observe(key.source, key.object, 11, 18);
assert.deepEqual(outputs, [19, 17]);

// 同一来源和对象的进度不能因新增订阅而重置。
const delivered = { A: 0, B: 0 };
app.subscribe("A", key, () => { delivered.A++; });
await app.emit(key.source, key.object, 1);
assert.deepEqual(delivered, { A: 1, B: 0 });
app.subscribe("B", key, () => { delivered.B++; });
await app.emit(key.source, key.object, 1);
assert.deepEqual(delivered, { A: 1, B: 0 }, "新订阅也不能重放已处理的序号");
await app.emit(key.source, key.object, 2);
assert.deepEqual(delivered, { A: 2, B: 1 });
app.close();

const times: [number, number][] = [];
let now = 0;
const queue = new Map<() => void, number>();
const stop = scheduleTime({ at: 10, policy: true }, async ({ at }) => {
  times.push([now, at]);
  return after({ at, delay: times.length === 1 ? 25 : null });
}, failed, { now: () => now, schedule(at, wake) { queue.set(wake, at); return () => queue.delete(wake); } });
for (now of [10, 34, 35, 90]) {
  for (const [wake, at] of queue) if (at <= now) { queue.delete(wake); wake(); }
  await setImmediate();
}
assert.deepEqual(times, [[10, 10], [35, 35]], "同时核对实际唤醒和记录时刻，34 时不能提前回调");
assert.equal(queue.size, 0);
stop();

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-events-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = dir.path;
const port = createServer().listen(0, "127.0.0.1");
await once(port, "listening");
const address = port.address();
assert(address && typeof address === "object");
const listen = "127.0.0.1:" + address.port;
await port[Symbol.asyncDispose]();
const admin = { connect: listen, tokenEnv: "JR_TEST_MANAGER" };
const reporter = { connect: listen, tokenEnv: "JR_TEST_SOURCE" };
for (const name of [admin.tokenEnv, reporter.tokenEnv, "JR_TEST_USER"]) process.env[name] = randomUUID();
const config = file("service.yaml");
const plugins = resolve(process.argv[2] ?? join(import.meta.dirname, ".."), "plugins");
await writeFile(config, JSON.stringify({
  listen, state: "state.json", log: "access.log", init: { plugins: { notify: "./identity.mjs" } },
  auth: { tokenEnv: "JR_TEST_USER", adminTokenEnv: admin.tokenEnv, reporters: [{ ...key, tokenEnv: reporter.tokenEnv }] },
}));
await writeFile(file("identity.mjs"), "export default value=>value;");
await writeFile(file("jr.yaml"), JSON.stringify({ plugins: {
  events: join(plugins, "events/jr.yaml"), time: join(plugins, "time/jr.yaml"),
  sample: { module: "./identity.mjs", readOnly: true },
} }));
const { registry } = await loadProject(file("jr.yaml"));
const runtime = createRuntime(registry);
const invoke = async (action: string, input: Json) =>
  (await runtime.run(expand({ run: { ["$" + action]: input } }, registry), randomUUID(), AbortSignal.timeout(5000)))[0].result;
assert.deepEqual(await invoke("time.after", { at: 12, delay: 10 }), { nextAt: 22 });

let server = await serve(config);
try {
  const register = { ...admin, name: "low", objects: [key.object], actions: ["notify"],
    when: { source: key.source, below: 20, reset: 30 }, request: { run: { $notify: "$trigger.value" } } };
  assert.deepEqual(await invoke("events.subscribe", register), { id: "low" });
  await invoke("events.subscribe", register);
  await assert.rejects(invoke("events.unsubscribe", { ...reporter, name: "low" }), { statusCode: 403 });
  await assert.rejects(invoke("events.observe", { ...reporter, ...key, object: "other", sequence: 1, value: 4 }), { statusCode: 403 });
  for (const [sequence, amount] of values.entries()) {
    if (sequence === 2) {
      await server.close();
      server = await serve(config);
    }
    await invoke("events.observe", { ...reporter, ...key, sequence, value: amount });
  }
  const client = await connect(admin);
  async function notifications(offset: number) {
    const page = await client.list(offset, 10);
    assert(object(page) && page.total === offset + 2 && Array.isArray(page.items));
    return Promise.all(page.items.map(async item => {
      assert(object(item) && typeof item.id === "string" && object(item.trigger));
      const { items } = await client.wait(item.id, AbortSignal.timeout(5000));
      assert(Array.isArray(items) && object(items[0]) && items[0].status === "done");
      return [item.trigger.name, items[0].result];
    }));
  }
  const expected = [["low", 19], ["low", 17]];
  assert.deepEqual(await notifications(0), expected);
  // 同一组观测改由本地计时器取样。每轮实参经槽位取值，采样函数仍然只返回数值。
  await invoke("events.observe", { ...reporter, ...key, sequence: values.length, value: 30 });
  const poll = Promise.withResolvers<void>();
  const cancel = scheduleTime({ at: Date.now(), policy: true }, async ({ occurrence, at }) => {
    const amount = values[occurrence - 1];
    await invoke("events.observe", { ...reporter, ...key, sequence: values.length + occurrence, value: { $sample: amount } });
    const done = occurrence === values.length;
    if (done) poll.resolve();
    return { nextAt: done ? null : at + 1 };
  }, poll.reject);
  const timeout = setTimeout(() => poll.reject(new Error("定时采样未完成")), 15_000);
  try {
    await poll.promise;
  } finally {
    clearTimeout(timeout);
    cancel();
  }
  assert.deepEqual(await notifications(2), expected);

  // 同一来源同一序号，分别走事件和观测。CLI 只持有上报权限，不能只凭 accepted 判断命中。
  await invoke("events.subscribe", { ...register, name: "changed", when: { event: key.source },
    request: { run: { $notify: "$trigger.object" } } });
  const reset = values.length * 2 + 1;
  await invoke("events.observe", { ...reporter, ...key, sequence: reset, value: 30 });
  const report = { ...reporter, ...key, sequence: reset + 1 };
  await writeFile(file("report.json"), JSON.stringify({ tasks: [
    { id: "emit", run: { "$events.emit": report } },
    { id: "observe", run: { "$events.observe": { ...report, value: { $sample: 13 } } } },
  ] }));
  const cli = process.argv[2] ? resolve(process.argv[2], "just-run.min.mjs") : resolve(import.meta.dirname, "../src/cli.ts");
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "run", "report.json"], {
    cwd: dir.path, windowsHide: true, timeout: 15_000,
    env: { SystemRoot: process.env.SystemRoot, JR_HOME: file("home"), JR_INVOKED_AS: "global-jr",
      [reporter.tokenEnv]: process.env[reporter.tokenEnv] },
  });
  assert.deepEqual(JSON.parse(stdout), [
    { id: "emit", result: { accepted: true } }, { id: "observe", result: { accepted: true } },
  ]);
  assert.deepEqual(Object.fromEntries(await notifications(4)), { changed: "account", low: 13 });
  await invoke("events.unsubscribe", { ...admin, name: "low" });
  await assert.rejects(invoke("events.observe", { ...report, sequence: report.sequence + 1, value: 19 }), { statusCode: 404 });
} finally {
  await server.close();
}
