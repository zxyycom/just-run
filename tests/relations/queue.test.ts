import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { test } from "node:test";
import { hold, reset, signal, starts, waitFor } from "../support/trace.ts";
import { blocked, inspect, prepareHost, receipt, settled, statuses, tasks, type Host } from "./host.ts";

// 提交时 one 已可排队，two 还没有调用。验证的不是显示位置，而是前置归还后谁先进入插件。
async function moveSuccessor(host: Host) {
  const state = await inspect(host);
  const find = (id: string) => state.queue.entries.find(row => row.ref?.batchId === "G" && row.ref.id === id)?.ref;
  const target = find("two"), before = find("one");
  assert(target && before);
  const moved = await host.manage("reorder", { revision: state.queue.revision, move: [{ target, before }] });
  assert("queue" in moved);
  assert.deepEqual(moved.queue.entries.flatMap(({ ref }) =>
    ref?.batchId === "G" && (ref.id === "one" || ref.id === "two") ? [ref.id] : []), ["two", "one"]);
}

test("前置失败经阻断项传给观察者，观察者仍按调整后的位置先获配", async t => {
  const { host } = await prepareHost(t);
  await host.manage("set-limit", { name: "cpu", value: 1 });
  await host.manage("pause-limit", { name: "cpu" });
  const fail = hold("bad");
  await host.submit("G", {
    tasks: tasks("bad", "blocked", "one", "two"),
    schedule: { relations: { blocked: { dependsOn: ["bad"] }, two: { observes: ["blocked"] } } },
  });
  await moveSuccessor(host);
  await host.manage("resume-limit", { name: "cpu" });
  fail("fail");
  const view = await receipt(host, "G", settled);
  assert.deepEqual(statuses(view), { bad: "failed", blocked: "failed", one: "done", two: "done" });
  blocked(view, "blocked", "bad");
  assert.deepEqual(starts, ["bad", "two", "one"]);
});

test("两张票同轮归还，后继必须在竞争者之前拿到全部容量", async t => {
  const { host } = await prepareHost(t);
  await host.manage("set-limit", { name: "cpu", value: 2 });
  const a = hold("a"), b = hold("b");
  await host.submit("G", {
    tasks: [...tasks("a", "b"), ...["one", "two"].map(id => ({ id, run: { $pair: { id } } }))],
    schedule: { relations: { two: { dependsOn: ["a", "b"] } } },
  });
  await waitFor("a", "b");
  await moveSuccessor(host);
  a();
  b();
  await receipt(host, "G");
  assert.deepEqual(starts.slice(2), ["two", "one"]);
});

test("重开后同键原票归还，另一批的后继按新队序获配，不能重复启动共享项", async t => {
  let { host, restart } = await prepareHost(t);
  await host.manage("set-limit", { name: "cpu", value: 1 });
  await host.manage("pause-limit", { name: "cpu" });
  const shared = (id: string) => ({ id, run: { $shared: { id, from: "same" } } });
  await host.submit("owner", { tasks: [shared("shared-owner")] });
  await host.submit("G", {
    tasks: [shared("gate"), ...tasks("one", "two")],
    schedule: { relations: { two: { dependsOn: ["gate"] } } },
  });
  await moveSuccessor(host);
  host = await restart();
  const restored = await inspect(host);
  assert.deepEqual(restored.queue.entries.map(row => row.ref?.id), ["shared-owner", "two", "one"]);
  await host.manage("resume-limit", { name: "cpu" });
  const sharedResult = await receipt(host, "G");
  assert.partialDeepStrictEqual(sharedResult.items.find(row => row.id === "gate"), { result: { id: "shared-owner" } });
  assert.partialDeepStrictEqual(await receipt(host, "owner"), { items: [{ result: { id: "shared-owner" } }] });
  assert.deepEqual(starts, ["shared-owner", "two", "one"]);
});

test("额度恢复刚落盘即中断：先接回的外部租约不能越过队首内部票", async t => {
  const { host, restart, state } = await prepareHost(t);
  const copy = state + "-copy";
  const lease = { id: "external", owner: "external-worker" };
  await host.manage("set-limit", { name: "cpu", value: 1 });
  await host.manage("pause-limit", { name: "cpu" });
  await host.submit("G", { tasks: tasks("first") });
  assert.partialDeepStrictEqual(await host.manage("lease", { ...lease, op: "acquire", uses: { cpu: 1 } }),
    { status: "queued" });
  const copied = signal("lease-copy");
  const unsubscribe = host.subscribe(({ kind }) => {
    if (kind !== "resume-limit") return;
    try {
      cpSync(state, copy);
      cpSync(state + ".journal", copy + ".journal", { recursive: true });
      copied.resolve();
    } catch (error) { copied.reject(error); }
  });
  try {
    await Promise.all([waitFor("lease-copy"), host.manage("resume-limit", { name: "cpu" })]);
  } finally {
    unsubscribe();
  }
  await receipt(host, "G");
  assert.deepEqual(starts, ["first"]);
  reset();
  const finish = hold("first");
  const restored = await restart(copy);
  await waitFor("first");
  assert.partialDeepStrictEqual(await restored.manage("lease", { ...lease, op: "query" }), { status: "queued" });
  finish();
  await receipt(restored, "G");
  assert.deepEqual(starts, ["first"]);
  assert.partialDeepStrictEqual(await restored.manage("lease", { ...lease, op: "query" }), { status: "granted" });
  assert.partialDeepStrictEqual(await restored.manage("lease", { ...lease, op: "release" }), { status: "released" });
  assert.equal((await inspect(restored)).usage.cpu, 0);
});
