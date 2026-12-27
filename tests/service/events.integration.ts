// node tests/service/events.integration.ts [完整交付目录]。用受限回环客户端上报，核对服务重启后的触发结果。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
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
  listen, state: "state.json", init: { plugins: { notify: "./identity.mjs" } },
  auth: { tokenEnv: "JR_TEST_USER", adminTokenEnv: admin.tokenEnv, reporters: [{ ...key, tokenEnv: reporter.tokenEnv }] },
}));
await writeFile(file("identity.mjs"), "export default value=>value;");
await writeFile(file("jr.yaml"), JSON.stringify({ plugins: {
  events: join(plugins, "events/jr.yaml"), time: join(plugins, "time/jr.yaml"),
  sample: { module: "./identity.mjs", readOnly: true },
} }));
const { registry } = await loadActions(file("jr.yaml"));
const runtime = createRuntime(registry);
function invoke(action: string, input: Json) {
  const [task] = expand({ run: { ["$" + action]: input } }, registry);
  return runtime.call(task.action, task.input, AbortSignal.timeout(5000));
}
assert.deepEqual(await invoke("time.after", { at: 12, delay: 10 }), { nextAt: 22 });

let server = await serve(config);
async function stop() {
  try { await server.close(); } finally { await server.closed; }
}
try {
  // 订阅内的引用属于触发请求，不能由注册方提前展开。
  const register = { ...admin, name: "low", objects: [key.object], actions: ["notify"],
    when: { source: key.source, below: 20, reset: 30 },
    request: { defs: { amount: "$trigger.value" }, run: { $notify: { $ref: "#/defs/amount" } } } };
  assert.deepEqual(await invoke("events.subscribe", register), { id: "low" });
  await invoke("events.subscribe", register);
  await assert.rejects(invoke("events.unsubscribe", { ...reporter, name: "low" }), { statusCode: 403 });
  await assert.rejects(invoke("events.observe", { ...reporter, ...key, object: "other", sequence: 1, value: 4 }), { statusCode: 403 });
  for (const [sequence, amount] of values.entries()) {
    if (sequence === 2) {
      await stop();
      server = await serve(config);
    }
    await invoke("events.observe", { ...reporter, ...key, sequence, value: amount });
  }
  const client = await connect(admin);
  async function notifications(offset: number) {
    const page = await client.list(offset, 2);
    assert(object(page) && Array.isArray(page.items));
    assert.equal(page.total, offset + 2);
    const results: [string, Json][] = [];
    for (const item of page.items) {
      assert(object(item) && typeof item.id === "string" && object(item.trigger) && typeof item.trigger.name === "string");
      const { items } = await client.wait(item.id, AbortSignal.timeout(5000));
      assert.equal(items.length, 1);
      assert.equal(items[0].status, "done");
      results.push([item.trigger.name, items[0].result]);
    }
    return results;
  }
  assert.deepEqual(await notifications(0), [["low", 19], ["low", 17]]);

  // 同一来源同一序号，分别走事件和观测。CLI 只持有上报权限，不能只凭 accepted 判断命中。
  await invoke("events.subscribe", { ...register, name: "changed", when: { event: key.source },
    request: { run: { $notify: "$trigger.object" } } });
  const reset = values.length;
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
      HOME: dir.path, USERPROFILE: dir.path, TMPDIR: dir.path, TMP: dir.path, TEMP: dir.path,
      [reporter.tokenEnv]: sourceToken },
  }), sourceToken);
  assert.deepEqual(JSON.parse(stdout), [
    { id: "emit", result: { accepted: true } }, { id: "observe", result: { accepted: true } },
  ]);
  assert.deepEqual(Object.fromEntries(await notifications(2)), { changed: "account", low: 13 });

  // 先复位，再用同一观测序号报低值，避免阈值尚未复位掩盖重复上报。
  const next = { ...report, sequence: report.sequence + 1 };
  await invoke("events.observe", { ...next, value: 30 });
  assert.deepEqual(await invoke("events.observe", { ...next, value: 12 }), { accepted: true });
  assert.deepEqual(await invoke("events.emit", report), { accepted: true });
  assert.partialDeepStrictEqual(await client.list(0, 1), { total: 4 });

  // 同一低值、同一事件换新序号都应触发，排除根本没有复位或始终忽略后续上报。
  const fresh = { ...next, sequence: next.sequence + 1 };
  await invoke("events.observe", { ...fresh, value: { $sample: 12 } });
  await invoke("events.emit", next);
  assert.deepEqual(Object.fromEntries(await notifications(4)), { changed: "account", low: 12 });

  assert.deepEqual(await invoke("events.unsubscribe", { ...admin, name: "low" }), { id: "low" });
  await assert.rejects(invoke("events.observe", { ...fresh, sequence: fresh.sequence + 1, value: 19 }), { statusCode: 404 });
} finally {
  await stop();
}
