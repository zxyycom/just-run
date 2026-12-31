import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { cpSync } from "node:fs";
import fs, { readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { mock, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { object } from "@just-run/contracts/values";
import { createBatchEvents } from "../../plugins/service/host/batch-events.ts";
import { openHost } from "../../plugins/service/host/host.ts";
import { openStore, prepareSnapshot } from "../../plugins/service/state/store.ts";
import { waitForReceipt } from "../support/host.ts";
import { prepareOrders } from "./orders.ts";

const gap = { statusCode: 410 };
const job = { run: { $job: { id: "b" } } };

test("多选重跑的两批共同接管，停止剩余项才结算，重开重放不另记事件", async () => {
  await using orders = await prepareOrders();
  const { after, command, result, settled } = await orders.withHost(async host => {
    const tasks = ["first", "second"].map(id => ({ id, ...job }));
    await host.submit("A", { tasks });
    const a = await waitForReceipt(host, "A");
    await host.submit("B", job);
    const b = await waitForReceipt(host, "B");
    await host.manage("pause-limit", { name: "cpu" });
    const { cursor: after } = await host.batchEventTail();
    const executionIds = [a.items[0], b.items[0], a.items[1]].map(row => row.executionId);
    const command = { id: "retry", op: "rerun", executionIds };
    const result = await host.controlExecutions(command);
    const [first, other, second] = result.items;
    assert.equal(first.submissionId, second.submissionId);
    const accepted = await host.batchEvents({ after });
    assert.deepEqual(accepted.items.map(row => [row.kind, row.submissionId]),
      [["accepted", first.submissionId], ["accepted", other.submissionId]]);
    await host.control(first.batchId, "stop", first.id);
    await waitForReceipt(host, first.batchId, row => row.items[0].status === "cancelled");
    assert.deepEqual(await host.batchEventTail(), { cursor: accepted.cursor });
    await host.controlExecutions({ op: "stop", id: "finish", executionIds: [other.executionId, second.executionId] });
    for (const batch of [first, other]) await waitForReceipt(host, batch.batchId, row => row.status === "cancelled");
    const settled = await host.batchEvents({ after });
    assert.deepEqual(settled.items.slice(2).map(row => [row.kind, row.submissionId]).sort(),
      [["settled", first.submissionId], ["settled", other.submissionId]].sort());
    return { after, command, result, settled };
  });
  await orders.withHost(async host => {
    const replay = await host.controlExecutions(command);
    assert.deepEqual(replay.items.map(row => row.executionId), result.items.map(row => row.executionId));
    assert.deepEqual(await host.batchEvents({ after }), settled);
  });
  assert.equal(await orders.history(), "发b;发b;发b;");
});

test("短窗只承认已提交边界；刚读完淘汰项能接续，再慢一条就有缺口", () => {
  const log = createBatchEvents(undefined, 3);
  const batch = { id: "B", submissionId: "one" };
  const { cursor: after } = log.tail();
  log.record("accepted", batch);
  const first = log.snapshot();
  log.record("activated", batch);
  log.record("settled", batch);
  const second = log.snapshot();
  log.record("removed", batch);
  const third = log.snapshot();
  assert.deepEqual(log.read({ after }).items, []);
  log.commit(first);
  const page = log.read({ after });
  assert.deepEqual(page.items.map(row => row.kind), ["accepted"]);
  assert.throws(() => log.read({ after, until: second.cursor }), gap);
  log.commit(second);
  page.items[0].id = "changed";
  assert.equal(log.read({ after }).items[0].id, "B");
  log.commit(third);
  assert.throws(() => log.read({ after }), gap);
  assert.throws(() => log.checkList(after), gap);
  assert.deepEqual(log.read({ after: page.cursor }).items.map(row => row.kind), ["activated", "settled", "removed"]);
  assert.throws(() => log.read({ after: third.cursor, until: second.cursor }), { statusCode: 400 });
  for (let i = 0; i < 8; i++) log.record("accepted", { id: String(i), submissionId: "other" + i });
  const burst = log.snapshot();
  log.commit(burst);
  assert.deepEqual(log.read({ after: burst.after }).items.map(row => row.sequence), [10, 11, 12]);
  assert.throws(() => log.read({ after: third.cursor }), gap);
});

test("回退到同一份待激活备份：旧分支的游标和上界在追平序号后仍不可用", async () => {
  await using orders = await prepareOrders();
  const { after, activation, old } = await orders.withHost(async host => {
    await host.manage("pause-limit", { name: "cpu" });
    const { submissionId } = await host.submitHeld("B", job);
    const activation = { batchId: "B", submissionId };
    const { cursor: after } = await host.batchEventTail();
    await orders.capture();
    await host.manage("activate", activation);
    return { after, activation, old: await host.batchEvents({ after }) };
  });
  await orders.reopen(async host => {
    await assert.rejects(host.batchEvents({ after: old.cursor }), gap);
    assert.deepEqual((await host.batchEvents({ after })).items, [], "共同起点只说明当前恢复分支上没有新事件");
    await host.manage("activate", activation);
    const branch = await host.batchEvents({ after });
    assert.equal(branch.items[0].sequence, old.items[0].sequence);
    assert.equal(branch.items[0].submissionId, activation.submissionId);
    await assert.rejects(host.batchEvents({ after: old.cursor }), gap);
    await assert.rejects(host.batchEvents({ after, until: old.until }), gap);
    assert.deepEqual((await host.batchEvents({ after: branch.cursor })).items, []);
  });
  assert.equal(await orders.history(), "");
});

for (const file of ["增量", "检查点"]) for (const published of [false, true]) {
  test(file + "发布" + (published ? "后" : "前") + "报错：接管、可见事件和实际外发一致", { timeout: 10_000 }, async () => {
    await using orders = await prepareOrders();
    const { state } = orders.config;
    // 完整快照重开后的首次变更要发布新代检查点，而非追加旧代增量。
    if (file === "检查点") await orders.withHost(host => host.batchEventTail());
    const host = await openHost(orders.config);
    const { cursor: after } = await host.batchEventTail();
    const dir = state + ".journal";
    const path = await realpath(file === "检查点" ? state : join(dir, (await readdir(dir))[0]));
    const move = fs.rename;
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const injected = mock.method(fs, "rename", async (from: string, to: string) => {
      if ((file === "检查点" ? to : from) !== path) return move(from, to);
      reached.resolve();
      await resume.promise;
      if (published) await move(from, to);
      throw Object.assign(new Error("模拟交接失败"), { code: "EIO" });
    });
    syncBuiltinESMExports();
    try {
      const submission = assert.rejects(host.submit("B", job), { statusCode: 503 });
      await reached.promise;
      const visible: string[] = [];
      const reading = host.batchEvents({ after }).then(page => visible.push(...page.items.map(row => row.kind)),
        error => { assert.equal(error.statusCode, 503); });
      await setImmediate();
      resume.resolve();
      await Promise.all([reading, submission]);
      assert.deepEqual(visible, [], "未确认的接管不能交给读者");
      await assert.rejects(host.batchEventTail(), { statusCode: 503 });
    } finally {
      resume.resolve();
      injected.mock.restore();
      syncBuiltinESMExports();
      await assert.rejects(host.close(), /保存失败/);
    }
    assert.equal(await orders.history(), "");
    await orders.withHost(async reopened => {
      const before = await reopened.batchEvents({ after });
      if (published) assert.equal(before.items[0].kind, "accepted");
      else {
        assert.deepEqual(before.items, []);
        await assert.rejects(reopened.query("B"), { statusCode: 404 });
      }
      const receipt = await reopened.submit("B", job);
      assert.equal((await waitForReceipt(reopened, "B")).status, "done");
      assert.deepEqual((await reopened.batchEvents({ after })).items.map(row => [row.kind, row.submissionId]),
        [["accepted", receipt.submissionId], ["settled", receipt.submissionId]]);
    });
    assert.equal(await orders.history(), "发b;");
  });
}

test("原调用已完成、宿主回执未结算时中断，重开补记一次结算而不重发", async () => {
  await using orders = await prepareOrders();
  const captured = { ...orders.captured };
  const after = await orders.withHost(async host => {
    const { cursor } = await host.batchEventTail();
    // 单项结束后、整批回执提交前，保留最后一份调用检查点。
    let error: unknown;
    host.subscribe(({ kind, revision }) => {
      if (kind !== "call") return;
      try {
        captured.state = orders.file("call-" + revision);
        cpSync(orders.config.state, captured.state);
        const dir = orders.config.state + ".journal";
        cpSync(dir, captured.state + ".journal", { recursive: true });
      } catch (cause) { error = cause; }
    });
    await host.submit("B", job);
    await waitForReceipt(host, "B");
    if (error) throw error;
    return cursor;
  });
  const store = await openStore(captured.state);
  try {
    assert(object(store.saved) && object(store.saved.data));
    assert.partialDeepStrictEqual(store.saved.data.calls, [{ state: { status: "done" } }]);
    const window = store.saved.data.batchEvents;
    assert(object(window) && Array.isArray(window.items));
    assert.deepEqual(window.items.map(row => row.kind), ["accepted"]);
  } finally {
    await store.close({ checkpoint: false });
  }
  const saved = await orders.withHost(async host => {
    assert.equal((await host.query("B")).status, "done");
    return host.batchEvents({ after });
  }, captured);
  assert.deepEqual(saved.items.map(row => row.kind), ["accepted", "settled"]);
  assert.deepEqual(await orders.withHost(host => host.batchEvents({ after }), captured), saved);
  assert.equal(await orders.history(), "发b;");
});

test("无事件的旧检查点升级不补造历史；新状态缺窗、错序或与现状矛盾时不能按旧版打开", async () => {
  await using orders = await prepareOrders();
  const { state } = orders.config;
  const { submissionId, cursor } = await orders.withHost(async host => {
    const { submissionId } = await host.submitHeld("B", job);
    return { submissionId, ...await host.batchEventTail() };
  });
  const original: unknown = JSON.parse(await readFile(state, "utf8"));
  assert(object(original) && object(original.data) && object(original.data.batchEvents));
  const { batchEvents, ...legacy } = original.data;
  const { items } = batchEvents;
  assert(Array.isArray(items) && object(items[0]));
  for (const window of [
    undefined, { ...batchEvents, items: [] }, { ...batchEvents, items: [{ ...items[0], sequence: 2 }] },
    { ...batchEvents, items: [{ ...items[0], kind: "removed" }] }, { ...batchEvents, items: [{ ...items[0], result: 1 }] },
  ]) {
    const data = { ...legacy, batchEvents: window };
    const damaged: string = JSON.stringify({ ...original, data, checksum: hash("sha256", JSON.stringify(data)) });
    await writeFile(state, damaged);
    await assert.rejects(openHost(orders.config), /批次事件/);
    assert.equal(await readFile(state, "utf8"), damaged);
  }
  const store = await openStore(orders.captured.state);
  try {
    await store.saveSnapshot(prepareSnapshot(legacy));
    await store.saveSnapshot(prepareSnapshot({ ...legacy, sequences: { old: 1 } }));
  } finally {
    await store.close({ checkpoint: false });
  }
  const after = await orders.reopen(async host => {
    await assert.rejects(host.batchEvents({ after: cursor }), gap);
    assert.equal((await host.query("B")).submissionId, submissionId);
    const saved: unknown = JSON.parse(await readFile(orders.captured.state, "utf8"));
    assert.partialDeepStrictEqual(saved, { format: 4, data: { batchEvents: { items: [] }, sequences: { old: 1 } } });
    return (await host.batchEventTail()).cursor;
  });
  const next = await orders.reopen(async host => {
    assert.deepEqual((await host.batchEvents({ after })).items, []);
    return host.submitHeld("C", job);
  });
  await orders.reopen(async host => {
    // B 的接管早于升级，只有 C 的接管可从日志核对。
    assert.equal((await host.query("B")).submissionId, submissionId);
    await host.control("B", "stop");
    await host.manage("cleanup", { id: "B" });
    assert.deepEqual((await host.batchEvents({ after })).items.map(row => [row.kind, row.submissionId]),
      [["accepted", next.submissionId], ["settled", submissionId], ["removed", submissionId]]);
  });
  assert.equal(await orders.history(), "");
});
