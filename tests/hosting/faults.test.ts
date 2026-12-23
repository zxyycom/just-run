import assert from "node:assert/strict";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";
import { hold, releaseAll, reset, starts, waitFor } from "../support/trace.ts";
import type { Job } from "./fault-job.ts";

const job = { module: join(import.meta.dirname, "fault-job.ts"), uses: { slots: 1 } };
const limits = { slots: 5 };

async function prepare(t: TestContext) {
  reset();
  const { file, put, open: start, close, cleanup } = await hostFixture(t);
  cleanup.defer(releaseAll); // 先放开合成回包，再让宿主排空插件并关闭。
  async function open(consecutive?: number | false) {
    await close();
    const init = { plugins: { job, alias: job }, limits, consecutive };
    await put("host.json", { state: "state", log: "events", init });
    return start();
  }
  return { file, open, close };
}

async function wait(host: Host, id: string, status: "failed" | "done" | "unconfirmed") {
  const view = await waitForReceipt(host, id, v => v.items[0].status === status);
  return view.items[0];
}

function submit(host: Host, input: Job, action = "job") {
  return host.submit(input.id, { run: { ["$" + action]: input } });
}

async function run(host: Host, input: Job, action = "job") {
  await submit(host, input, action);
  await wait(host, input.id, input.reason ? "failed" : "done");
}

async function inspect(host: Host) {
  const state = await host.manage("inspect", {});
  assert("faults" in state && "usage" in state);
  return state;
}

function assertSent(...expected: string[]) {
  assert.deepEqual(starts.toSorted(), expected.toSorted());
}

const unknown = (count: number, stopped = false) => ({ name: "site", reason: "unknown", count, stopped });
const offline = { name: "site", reason: "site-offline", count: 1, stopped: true };
const restore = (host: Host, name = "site") => host.manage("restore-fault", { name });

test("同一依赖跨批、跨动作累计 unknown，重开沿用原计数和默认阈值 3", async t => {
  const { open } = await prepare(t);
  const host = await open();
  await run(host, { id: "first", reason: "unknown" });
  assert.deepEqual((await inspect(host)).faults, [unknown(1)]);
  await run(host, { id: "between", name: "other" });
  await run(host, { id: "second", reason: "unknown" }, "alias");
  await assert.rejects(restore(host), { statusCode: 409 });
  assert.deepEqual((await inspect(host)).faults, [unknown(2)]);

  const reopened = await open(false); // 修改 init 不得覆盖已保存的阈值。
  assert.deepEqual((await inspect(reopened)).faults, [unknown(2)]);
  await run(reopened, { id: "third", reason: "unknown" });
  assert.deepEqual((await inspect(reopened)).faults, [unknown(3, true)]);
  assertSent("first", "between", "second", "third");
});

test("停发后重开：原单和其他依赖继续，恢复批次和调额都不能代替恢复依赖", async t => {
  const { open } = await prepare(t);
  const host = await open(2);
  await run(host, { id: "first", reason: "unknown" });
  await submit(host, { id: "live", outcome: "accepted" });
  await wait(host, "live", "unconfirmed");
  await submit(host, { id: "uncertain", reason: "unknown", outcome: "uncertain" });
  await wait(host, "uncertain", "unconfirmed");
  const stopped = await inspect(host);
  assert.deepEqual(stopped.faults, [unknown(2, true)]);
  assert.equal(stopped.limits.slots, limits.slots);
  await submit(host, { id: "held" }, "alias");
  await waitFor("waiting:held");
  assertSent("first", "live", "uncertain");

  const reopened = await open();
  assert.equal((await reopened.control("held", "pause")).status, "paused");
  await reopened.control("held", "resume");
  await reopened.manage("set-limit", { name: "slots", value: 6 });
  await waitFor("resumed:held");
  await run(reopened, { id: "after", name: "other" });
  assert.partialDeepStrictEqual(await wait(reopened, "live", "done"), { result: "order-17" });
  await wait(reopened, "uncertain", "unconfirmed");
  assertSent("first", "live", "uncertain", "after");
  assert.deepEqual((await inspect(reopened)).faults, [unknown(2, true)]);

  const response = await restore(reopened);
  assert("faults" in response);
  assert.deepEqual(response.faults, []);
  await assert.rejects(restore(reopened), { statusCode: 409 });
  await wait(reopened, "held", "done");
  assertSent("first", "live", "uncertain", "after", "held");
  const restored = await inspect(reopened);
  assert.equal(restored.limits.slots, 6, "恢复依赖不能回滚调额");
  assert.equal(restored.usage.slots, 1, "受理不明项保留占用");
});

for (const value of [1, 2.5]) {
  test("建新状态时拒绝非法阈值 init.consecutive = " + value, async t => {
    const { open } = await prepare(t);
    await assert.rejects(open(value), /consecutive/);
  });
}

test("停发前按回包顺序计数：先发后报的成功打断连续 unknown", async t => {
  const { open } = await prepare(t);
  const host = await open(2);
  const clear = hold("clear");
  await submit(host, { id: "clear" });
  await waitFor("clear");
  await run(host, { id: "before", reason: "unknown" });
  assert.deepEqual((await inspect(host)).faults, [unknown(1)]);
  clear();
  await wait(host, "clear", "done");
  assert.deepEqual((await inspect(host)).faults, []);
  await run(host, { id: "after", reason: "unknown" });
  assert.deepEqual((await inspect(host)).faults, [unknown(1)]);
});

test("达到自定义阈值 2 后，迟到的成功回包不能解除停发", async t => {
  const { open } = await prepare(t);
  const host = await open(2);
  const release = hold("late");
  await submit(host, { id: "late" });
  await waitFor("late");
  await run(host, { id: "first", reason: "unknown" });
  await run(host, { id: "second", reason: "unknown" });
  assert.deepEqual((await inspect(host)).faults, [unknown(2, true)]);
  await submit(host, { id: "held" });
  await waitFor("waiting:held");
  release();
  await wait(host, "late", "done");
  assert.deepEqual((await inspect(host)).faults, [unknown(2, true)]);
  assertSent("late", "first", "second");
});

test("关闭连续计数仍按明确故障停发，恢复账号只放行该账号的等待项", async t => {
  const { open } = await prepare(t);
  const host = await open(false);
  await run(host, { id: "first", reason: "unknown" });
  assert.deepEqual((await inspect(host)).faults, []);
  await run(host, { id: "down", reason: "site-offline" });
  assert.deepEqual((await inspect(host)).faults, [offline]);
  await run(host, { id: "debt", name: "account", reason: "account-unpaid" });
  await submit(host, { id: "site-waiter" });
  await submit(host, { id: "account-waiter", name: "account" });
  await waitFor("waiting:site-waiter", "waiting:account-waiter");
  await restore(host, "account");
  await wait(host, "account-waiter", "done");
  assert.deepEqual((await inspect(host)).faults, [offline]);
  assertSent("first", "down", "debt", "account-waiter");
});

test("恢复落盘失败时不放行，重开保留停发和前一次已成功的恢复", async t => {
  const { open, close, file } = await prepare(t);
  const host = await open(false);
  await run(host, { id: "down", reason: "site-offline" });
  await run(host, { id: "debt", name: "account", reason: "account-unpaid" });
  await submit(host, { id: "later" });
  await waitFor("waiting:later");
  await restore(host, "account");

  // 只阻断本次恢复写入。关闭后原样放回主文件，保留同代增量。
  await rename(file("state"), file("stopped"));
  await mkdir(file("state"));
  await assert.rejects(restore(host), { statusCode: 503 });
  await assert.rejects(close(), /保存失败/);
  assertSent("down", "debt");
  await rename(file("state"), file("obstruction"));
  await rename(file("stopped"), file("state"));

  const reopened = await open();
  await waitFor("resumed:later");
  assert.deepEqual((await inspect(reopened)).faults, [offline]);
  assertSent("down", "debt");
  await restore(reopened);
  await wait(reopened, "later", "done");
  assertSent("down", "debt", "later");
});
