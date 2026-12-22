// node workflows/faults.ts。只在临时宿主里报告故障，用动作记录代替外部请求。
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import type { FaultReason } from "../src/model.ts";
import { hold, releaseAll, reset, starts, waitFor } from "./support/relations/trace.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-faults-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
const job = { module: join(import.meta.dirname, "support/faults.ts"), uses: { slots: 1 } };
const limits = { slots: 5 };
async function open(state: string, consecutive?: number | false) {
  const config = file("host.json");
  const init = { plugins: { job, alias: job }, limits, consecutive };
  await writeFile(config, JSON.stringify({ state, log: "events", init }));
  return openHost(config);
}

let host = await open("default.json");
type Item = Awaited<ReturnType<typeof host.query>>["items"][number];
async function wait(id: string, status: Item["status"]) {
  const end = Date.now() + 5000;
  for (;;) {
    const [item] = (await host.query(id)).items;
    if (item.status === status) return item;
    if (Date.now() > end) assert.fail(id + " 等待超时：" + JSON.stringify(item));
    await delay(5);
  }
}
function submit(id: string, reason: FaultReason | null = null, name = "site", action = "job") {
  return host.submit(id, { run: { ["$" + action]: { id, name, reason } } });
}
async function run(id: string, reason: FaultReason | null, name = "site", action = "job") {
  await submit(id, reason, name, action);
  await wait(id, reason ? "failed" : "done");
}
async function inspect() {
  const state = await host.manage("inspect", {});
  assert("faults" in state && "usage" in state);
  return state;
}
const unknown = (count: number, stopped = false) => ({ name: "site", reason: "unknown", count, stopped });
const restore = (name = "site") => host.manage("restore-fault", { name });

async function recovery() {
  await run("first", "unknown");
  assert.deepEqual((await inspect()).faults, [unknown(1)]);
  await run("between", null, "other");
  await run("second", "unknown", "site", "alias");
  await assert.rejects(restore(), { statusCode: 409 });
  assert.deepEqual((await inspect()).faults, [unknown(2)]);
  await host.close();

  host = await open("default.json", false); // 改动 init 不得覆盖原阈值。
  assert.deepEqual((await inspect()).faults, [unknown(2)]);
  await submit("live");
  await wait("live", "unconfirmed");
  await submit("uncertain", "unknown");
  await wait("uncertain", "unconfirmed");
  const stopped = await inspect();
  assert.deepEqual(stopped.faults, [unknown(3, true)]);
  assert.deepEqual(stopped.limits, limits, "停发不改变共享额度");
  await submit("held", null, "site", "alias");
  await waitFor("waiting:held");
  const sent = ["first", "between", "second", "live", "uncertain"];
  assert.deepEqual(starts, sent);
  await host.close();

  host = await open("default.json");
  assert.equal((await host.control("held", "pause")).status, "paused");
  await host.control("held", "resume");
  await host.manage("set-limit", { name: "slots", value: 6 });
  await run("after", null, "other");
  assert.partialDeepStrictEqual(await wait("live", "done"), { result: "order-17" });
  await wait("uncertain", "unconfirmed");
  assert.deepEqual(starts, [...sent, "after"]);
  assert.deepEqual((await inspect()).faults, [unknown(3, true)], "批次恢复和调额不能解除停发");
  const response = await restore();
  assert("faults" in response);
  assert.deepEqual(response.faults, []);
  await assert.rejects(restore(), { statusCode: 409 });
  await wait("held", "done");
  assert.deepEqual(starts, [...sent, "after", "held"]);
  const restored = await inspect();
  assert.equal(restored.limits.slots, 6, "恢复依赖不能回滚调额");
  assert.equal(restored.usage.slots, 1, "受理不明项保留占用");
  console.log("跨批、跨动作累计，重启后第 3 次停发；原单和其他依赖继续，恢复只放行等待项。");
}

async function options() {
  await host.close();
  reset();
  for (const value of [1, 2.5]) await assert.rejects(async () => (await open("invalid.json", value)).close(), /consecutive/);
  host = await open("custom.json", 2);
  const clear = hold("clear");
  await submit("clear");
  await waitFor("clear");
  await run("before", "unknown");
  assert.deepEqual((await inspect()).faults, [unknown(1)]);
  clear();
  await wait("clear", "done");
  assert.deepEqual((await inspect()).faults, [], "先发后报的成功仍打断计数");
  const release = hold("late");
  await submit("late");
  await waitFor("late");
  await run("first", "unknown");
  await run("second", "unknown");
  assert.deepEqual((await inspect()).faults, [unknown(2, true)]);
  release();
  await wait("late", "done");
  assert.deepEqual((await inspect()).faults, [unknown(2, true)], "迟到的成功回包不能解除停发");
  console.log("拒绝阈值 1 和小数；阈值 2 时，成功报告能打断计数，但不能解除停发。");
}

async function failedRestore() {
  await host.close();
  reset();
  host = await open("off.json", false);
  await run("first", "unknown");
  assert.deepEqual((await inspect()).faults, []);
  await run("down", "site-offline");
  const offline = { name: "site", reason: "site-offline", count: 1, stopped: true };
  assert.deepEqual((await inspect()).faults, [offline]);
  await run("debt", "account-unpaid", "account");
  await submit("later");
  await waitFor("waiting:later");
  await restore("account");
  assert.deepEqual((await inspect()).faults, [offline], "只恢复指定依赖");

  // 只阻断本次恢复写入。保存失败不能放行；重开时仍用原主文件和同代增量。
  await rename(file("off.json"), file("stopped.json"));
  await mkdir(file("off.json"));
  await assert.rejects(restore(), { statusCode: 503 });
  await assert.rejects(host.close(), /保存失败/);
  await rename(file("off.json"), file("obstruction"));
  await rename(file("stopped.json"), file("off.json"));
  host = await open("off.json");
  assert.deepEqual((await inspect()).faults, [offline]);
  assert.deepEqual(starts, ["first", "down", "debt"]);
  await restore();
  await wait("later", "done");
  assert.deepEqual(starts, ["first", "down", "debt", "later"]);
  console.log("关闭连续计数仍按明确故障分别停发；恢复写入失败后重开仍停发。");
}

try {
  await recovery();
  await options();
  await failedRestore();
} finally {
  releaseAll();
  await host.close();
}
