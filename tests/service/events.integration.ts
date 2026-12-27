// node tests/service/events.integration.ts [完整交付目录]。用受限回环客户端上报，核对服务重启后的触发结果。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { scheduleTime } from "../../plugins/time/index.ts";
import { connect } from "../../plugins/service/client.ts";
import { object, type Json } from "@just-run/contracts/values";
import { loadActions } from "../../plugins/local/requests.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { serve } from "../../plugins/service/server.ts";
import { checkedOutput } from "./child-output.ts";
import { loopback } from "../support/loopback.ts";

const values = [20, 19, 18, 29, 12, 30, 20, 17, 16];
const key = { source: "balance", object: "account" };
await using dir = await mkdtempDisposable(join(tmpdir(), "jr-events-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = dir.path;
const listen = await loopback();
const admin = { connect: listen, tokenEnv: "JR_TEST_MANAGER" };
const reporter = { connect: listen, tokenEnv: "JR_TEST_SOURCE" };
process.env[admin.tokenEnv] = randomUUID();
process.env.JR_TEST_USER = randomUUID();
const sourceToken = process.env[reporter.tokenEnv] = randomUUID();
const config = file("service.yaml");
const plugins = resolve(process.argv[2] ?? join(import.meta.dirname, "../.."), "plugins");
await writeFile(config, JSON.stringify({
  listen, state: "state.json", log: "access.log", init: { plugins: { notify: "./identity.mjs" } },
  auth: { tokenEnv: "JR_TEST_USER", adminTokenEnv: admin.tokenEnv, reporters: [{ ...key, tokenEnv: reporter.tokenEnv }] },
}));
await writeFile(file("identity.mjs"), "export default value=>value;");
await writeFile(file("jr.yaml"), JSON.stringify({ plugins: {
  events: join(plugins, "events/jr.yaml"), time: join(plugins, "time/jr.yaml"),
  sample: { module: "./identity.mjs", readOnly: true },
} }));
const { registry } = await loadActions(file("jr.yaml"));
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
      await server.closed;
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
  const cli = process.argv[2] ? resolve(process.argv[2], "just-run.min.mjs") : sourceLauncher;
  const { stdout } = await checkedOutput(promisify(execFile)(process.execPath, [cli, "run", "report.json"], {
    cwd: dir.path, windowsHide: true, timeout: 15_000,
    env: { SystemRoot: process.env.SystemRoot, JR_HOME: file("home"), JR_INVOKED_AS: "global-jr",
      [reporter.tokenEnv]: sourceToken },
  }), sourceToken);
  assert.deepEqual(JSON.parse(stdout), [
    { id: "emit", result: { accepted: true } }, { id: "observe", result: { accepted: true } },
  ]);
  assert.deepEqual(Object.fromEntries(await notifications(4)), { changed: "account", low: 13 });

  // 先复位，再用同一观测序号报低值，避免阈值尚未复位掩盖重复上报。
  const next = { ...report, sequence: report.sequence + 1 };
  await invoke("events.observe", { ...next, value: 30 });
  assert.deepEqual(await invoke("events.observe", { ...next, value: 12 }), { accepted: true });
  assert.deepEqual(await invoke("events.emit", report), { accepted: true });
  const page = await client.list(0, 1);
  assert(object(page) && page.total === 6);

  await invoke("events.unsubscribe", { ...admin, name: "low" });
  await assert.rejects(invoke("events.observe", { ...next, sequence: next.sequence + 1, value: 19 }), { statusCode: 404 });
} finally {
  await server.close();
  await server.closed;
}
