import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { hold, keys, signal, starts, waitFor } from "../support/trace.ts";
import { inspect, prepareHost, receipt, statuses, tasks } from "./host.ts";

test("激活前不求键；插队批失败和嵌套受理未决并存，重开查实后无人操作也回接", async t => {
  let { host, restart } = await prepareHost(t);
  const request = { tasks: [
    { id: "parent", run: { $keyed: { id: "parent", from: { $read: { id: "remote" } } } } },
    ...tasks("rejected"),
  ] };
  const held = await host.submitHeld("B", request);
  host = await restart();
  const replay = await host.submitHeld("B", request);
  assert.partialDeepStrictEqual(replay, { submissionId: held.submissionId, activation: { status: "held" } });
  assert.deepEqual(statuses(replay), { parent: "paused", rejected: "paused" });
  assert.partialDeepStrictEqual(await host.manage("inspect", {}), { usage: { cpu: 0, gpu: 0 } });
  const finishOld = hold("in-flight");
  const old = await host.submit("A", {
    tasks: tasks("in-flight", "later"), schedule: { relations: { later: { observes: ["in-flight"] } } },
  });
  await waitFor("in-flight");
  const before = await inspect(host);
  assert(!before.items.some(row => row.batchId === "B"));
  assert.equal(keys.length, 0, "待激活期间及重开时不能提前求键");
  assert.deepEqual(starts, ["in-flight"]);

  const reject = hold("rejected"), interrupt = hold("remote");
  const intent = {
    batchId: "B", submissionId: held.submissionId, revision: before.queue.revision,
    pause: { batchId: "A", submissionId: old.submissionId, items: ["later"] },
  };
  await host.manage("activate", intent);
  await waitFor("remote", "rejected");
  assert(keys.includes("parent"));
  // 尚无根票时子调用已在途。暂停新工作，不能把接续原单也挡在暂停外。
  await host.control("B", "pause", "parent");
  interrupt();
  finishOld();
  reject("fail");
  await receipt(host, "A", v => statuses(v)["in-flight"] === "done");
  const pending = await receipt(host, "B", v => v.status === "unconfirmed");
  assert.deepEqual(statuses(pending), { parent: "unconfirmed", rejected: "failed" });
  assert.partialDeepStrictEqual(pending.activation, { pause: { status: "waiting" } });
  assert.equal((await host.control("A", "resume", "later")).status, "paused");

  const confirm = hold("resume:ticket-remote");
  host = await restart();
  await waitFor("resume:ticket-remote");
  assert(!starts.includes("later"));
  // 只暂停了父项。先查实求键结束后新登记的根票也已暂停，再手动放行。
  confirm();
  const timeout = AbortSignal.timeout(5000);
  for (;;) {
    const state = await inspect(host);
    if (state.items.some(row => row.action === "keyed" && row.status === "paused")) break;
    await delay(5, undefined, { signal: timeout });
  }
  assert(!starts.includes("parent"));
  assert(!starts.includes("later"), "子调用已查实不等于父项已结算，仍须等待插队批");
  await host.control("B", "resume", "parent");
  await waitFor("later");
  const settledB = await host.manage("activate", intent);
  assert.partialDeepStrictEqual(settledB, { status: "failed", activation: { pause: { status: "released" } } });
  await receipt(host, "A");
  assert.deepEqual(starts.slice(0, 3).toSorted(), ["in-flight", "rejected", "remote"]);
  assert.deepEqual(starts.slice(3), ["resume:ticket-remote", "parent", "later"]);
});

test("旧项进入嵌套求键、获配或结算，即使使用最新修订也不能插队拦截", async t => {
  const { host } = await prepareHost(t);
  const unlock = hold("prepare"), keyed = hold("lookup"), finish = hold("existing");
  const a = await host.submit("A", {
    tasks: [...tasks("prepare"), { id: "existing", run: { $keyed: { id: "existing", from: { $read: { id: "lookup" } } } } }],
    schedule: { relations: { existing: { dependsOn: ["prepare"] } } },
  });
  const b = await host.submitHeld("B", { tasks: tasks("later") });
  const intent = {
    batchId: b.id, submissionId: b.submissionId,
    pause: { batchId: a.id, submissionId: a.submissionId, items: ["existing"] },
  };
  async function stale() {
    const state = await inspect(host);
    const old = await host.query("A");
    await assert.rejects(host.manage("activate", { ...intent, revision: state.queue.revision }), { statusCode: 409 });
    assert.deepEqual((await inspect(host)).queue, state.queue);
    assert.deepEqual(await host.query("A"), old);
    assert.deepEqual(await host.query("B"), b);
  }
  unlock();
  await waitFor("lookup");
  await stale();
  keyed();
  await waitFor("existing");
  await stale();
  finish();
  await receipt(host, "A");
  await stale();
  assert.deepEqual(starts, ["prepare", "lookup", "existing"]);
});

test("待激活计划停止或清理后复用批号，旧接管身份不能激活新计划", async t => {
  const { host } = await prepareHost(t);
  const request = { tasks: tasks("later") };
  const b = await host.submitHeld("B", request);
  await host.control("B", "stop");
  const plain = { batchId: b.id, submissionId: b.submissionId };
  await assert.rejects(host.manage("activate", plain), { statusCode: 409 });
  await host.control("B", "cleanup");
  const replacement = await host.submitHeld("B", request);
  await assert.rejects(host.manage("activate", plain), { statusCode: 409 });
  assert.notEqual(replacement.submissionId, b.submissionId);
  assert.deepEqual(await host.query("B"), replacement);
  assert.deepEqual(starts, []);
});

test("两次插队覆盖同一旧项，最后一批结算与回接之间关闭，重启只补剩余动作", async t => {
  let { host, restart } = await prepareHost(t);
  await host.manage("pause-limit", { name: "cpu" });
  const old = await host.submit("A", { tasks: tasks("old") });
  const finish = hold("C");
  for (const batchId of ["B", "C"]) {
    const { submissionId } = await host.submitHeld(batchId, { tasks: tasks(batchId) });
    const state = await inspect(host);
    await host.manage("activate", {
      batchId, submissionId, revision: state.queue.revision,
      pause: { batchId: old.id, submissionId: old.submissionId, items: ["old"] },
    });
  }
  await host.manage("resume-limit", { name: "cpu" });
  await waitFor("C");
  await receipt(host, "B");
  const waiting = await host.query("A");
  assert.equal(waiting.status, "paused");
  assert.deepEqual(waiting.items[0].pausedBy, ["C"]);
  let released = false;
  const unsubscribe = host.subscribe(({ kind }) => {
    if (kind === "settle") signal("closed").resolve(host.close());
    if (kind === "release") released = true;
  });
  try {
    finish();
    await waitFor("closed");
  } finally {
    unsubscribe();
  }
  assert(!released, "关闭前不能已发布第二次回接");
  assert.deepEqual(starts.toSorted(), ["B", "C"]);
  host = await restart();
  await waitFor("old");
  await receipt(host, "A");
  assert.deepEqual(starts.toSorted(), ["B", "C", "old"]);
  assert.partialDeepStrictEqual(await host.query("C"), { activation: { pause: { status: "released" } } });
});
