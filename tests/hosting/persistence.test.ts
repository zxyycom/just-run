import assert from "node:assert/strict";
import { cp, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../../plugins/just-run/service/host/host.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { createScheduler } from "../../packages/runtime/scheduling/scheduler.ts";
import { openStore, prepareSnapshot } from "../../plugins/just-run/service/state/store.ts";
import { State } from "../../vendor/scheduler-core/src/state.ts";
import { waitForReceipt, type Host } from "../support/host.ts";
import { prepareOrders } from "./orders.ts";

type Orders = Awaited<ReturnType<typeof prepareOrders>>;

async function done(host: Host, id: string) {
  const view = await waitForReceipt(host, id);
  assert.equal(view.status, "done", JSON.stringify(view));
  return view;
}

async function readSnapshot(path: string, format = 1) {
  const saved: unknown = JSON.parse(await readFile(path, "utf8"));
  assert(object(saved) && object(saved.data) && object(saved.data.scheduler));
  assert.equal(saved.format, format);
  const { scheduler } = saved.data;
  assert(object(scheduler.state) && Array.isArray(scheduler.state.tasks));
  return { data: saved.data, scheduler, state: scheduler.state, tasks: scheduler.state.tasks };
}

async function segment(state: string) {
  const names = await readdir(state + ".journal");
  assert.equal(names.length, 1);
  return join(state + ".journal", names[0]);
}

async function checkDeltas(state: string) {
  await readSnapshot(state, 2);
  const records = await readFile(await segment(state), "utf8");
  assert(records.trimEnd().split("\n").length > 1, "需要跨连续增量恢复");
}

const first = { run: { $job: { id: "a" } } };

async function completeFirst(host: Host) {
  await host.submit("A", first);
  return done(host, "A");
}

test("旧请求即使 priority 为 0 也拒绝接管，改正后可用原号提交", async () => {
  await using orders = await prepareOrders();
  await orders.withHost(async host => {
    await assert.rejects(host.submit("A", { ...first, schedule: { priority: 0 } }),
      { statusCode: 400, message: /\/schedule\/priority/ });
    assert.equal((await host.list(0, 10)).total, 0);
    await completeFirst(host);
  });
  assert.equal(await orders.history(), "发a;");
});

test("清理后落盘只留共享池和排队批次的额度，重开后同号可换上限", async () => {
  await using orders = await prepareOrders();
  const schedule = { limits: { cpu: 1 } };
  await orders.withHost(async host => {
    await host.submit("A", { ...first, schedule });
    await done(host, "A");
    await host.manage("pause-limit", { name: "cpu" });
    await host.submit("B", { run: { $job: { id: "b" } }, schedule });
    await waitForReceipt(host, "B", view => view.items[0].reasons.some(r => r.paused));
    await host.control("A", "cleanup");
    await orders.capture();
  });
  // 重开会清理旧版留下的无主池，必须在重开前核对实际保存的内容。
  const { state } = await readSnapshot(orders.config.state);
  assert(object(state.limits));
  assert.equal(Object.keys(state.limits).length, 2);
  await checkDeltas(orders.captured.state);
  await orders.reopen(async host => {
    assert.equal((await inspect(host)).queue.revision, state.revision, "重放后不应再补清旧池");
    await host.manage("resume-limit", { name: "cpu" });
    await done(host, "B");
    await host.manage("set-limit", { name: "cpu", value: 2 });
    // 同一个动作这次实际需要两份，若沿用旧批上限就无法派发。
    const pair = { limits: { cpu: 2 }, resources: { pair: { cpu: 2 } }, map: { cpu: "pair" } };
    await host.submit("A", { ...first, schedule: pair });
    await done(host, "A");
  });
  assert.equal(await orders.history(), "发a;发b;发a;");
});

// 发票计数相同不能证明票据相同。按调用号核对每张票，不约束序列化行序。
function tickets({ data, tasks }: Awaited<ReturnType<typeof readSnapshot>>) {
  const runs = new Map(tasks.map((row: unknown) => {
    assert(object(row) && object(row.task) && typeof row.task.id === "string" && typeof row.run === "string");
    return [row.task.id, row.run] as const;
  }));
  assert(Array.isArray(data.calls) && data.calls.length === 2);
  const ids = data.calls.map((call: unknown) => {
    assert(object(call) && typeof call.callId === "string");
    return call.callId;
  });
  assert.equal(tasks.length, ids.length);
  assert.equal(runs.size, ids.length);
  assert.deepEqual(new Set(runs.keys()), new Set(ids));
  return runs;
}

test("连续增量恢复原调用和在途票，已完成项不重跑，按原号重放只返回回执", async () => {
  await using orders = await prepareOrders();
  const completed = await orders.withHost(completeFirst);
  const { id, request, submissionId } = await orders.interrupt([1]);
  await checkDeltas(orders.captured.state);
  const full = await readSnapshot(orders.config.state);
  assert(full.tasks.some((row: unknown) => object(row) && row.status === "running" && row.run), "对照组必须保留在途票");
  assert.equal(await orders.history(), "发a;发b;");

  const after = await orders.reopen(async host => {
    assert.partialDeepStrictEqual(await host.query("A"), {
      submissionId: completed.submissionId, status: "done", items: [{ result: "已完成" }],
    });
    const receipt = await done(host, id);
    assert.partialDeepStrictEqual(receipt, { submissionId, items: [{ result: 17 }] });
    const calls = await orders.history();
    assert.equal(calls, "发a;发b;查17/1;", "A 不重跑，B 只按原进度续查一次");
    assert.deepEqual(await host.submit(id, request), receipt);
    return calls;
  });
  assert.equal(await orders.history(), after, "重放不应联系上游");
  const restored = await readSnapshot(orders.captured.state);
  assert.deepEqual(tickets(restored), tickets(full));
});

async function rejectedStart(orders: Orders, source: Orders["config"], expected: RegExp) {
  async function files() {
    const dir = source.state + ".journal";
    const contents = new Map([[source.state, await readFile(source.state)]]);
    for (const name of await readdir(dir)) contents.set(name, await readFile(join(dir, name)));
    return contents;
  }
  const before = await files();
  const calls = await orders.history();
  let opened: Host | undefined;
  try {
    await assert.rejects(async () => { opened = await openHost(source); }, expected);
  } finally {
    await opened?.close();
  }
  assert.deepEqual(await files(), before, "启动失败不能合并、清理或覆盖任何状态文件");
  assert.equal(await orders.history(), calls, "启动失败不能外发或续查");
}

async function rejectSnapshot(orders: Orders, data: Record<string, unknown>, reason: RegExp) {
  const state = orders.file("invalid");
  const store = await openStore(state);
  try {
    await store.saveSnapshot(prepareSnapshot(data));
  } finally {
    await store.close();
  }
  await rejectedStart(orders, { ...orders.config, state }, reason);
}

test("单独回退主文件不能丢弃已提交的增量，拒绝启动并保留现场", async () => {
  await using orders = await prepareOrders();
  await orders.withHost(completeFirst);
  const earlier = await readFile(orders.config.state);
  await orders.interrupt([1]);
  await writeFile(orders.captured.state, earlier);
  await rejectedStart(orders, orders.captured, /读取失败/);
});

test("init 非法时拒绝启动，不提前合并增量或清理换代留下的空段", async () => {
  await using orders = await prepareOrders();
  await orders.interrupt([1]);
  const { data } = await readSnapshot(orders.config.state);
  const staged = orders.file("staged");
  const store = await openStore(staged);
  try {
    await store.saveSnapshot(prepareSnapshot(data));
    const head = await segment(staged);
    await cp(head, join(orders.captured.state + ".journal", basename(head)));
  } finally {
    await store.close();
  }
  const { captured } = orders;
  await rejectedStart(orders, { ...captured, config: { ...captured.config, init: false } }, /init.*对象/);
});

test("增量恢复的正文缺少故障快照时拒绝启动并保留现场", async () => {
  await using orders = await prepareOrders();
  await orders.interrupt([1]);
  const { data } = await readSnapshot(orders.config.state);
  const state = orders.file("invalid");
  const store = await openStore(state);
  try {
    await store.saveSnapshot(prepareSnapshot(data));
    await store.saveSnapshot(prepareSnapshot({ ...data, faults: undefined }));
  } finally {
    await store.close({ checkpoint: false });
  }
  await rejectedStart(orders, { ...orders.config, state }, /缺少故障快照/);
});

test("调度快照仍为旧准入版本时拒绝启动并保留现场", async () => {
  await using orders = await prepareOrders();
  await orders.interrupt([1]);
  const { data, scheduler } = await readSnapshot(orders.config.state);
  assert.equal(scheduler.admissionVersion, 3);
  await rejectSnapshot(orders, {
    ...data, scheduler: { ...scheduler, admissionVersion: 2 },
  }, /调度快照.*准入版本/);
});

for (const damage of ["缺失", "同代重复"]) {
  test("增量文件" + damage + "：拒绝提交、不通知、不派发，修复重启后没有幽灵提交", async () => {
    await using orders = await prepareOrders();
    const { config, file } = orders;
    const host = await openHost(config);
    const events: string[] = [];
    try {
      host.subscribe(event => { events.push(event.kind); });
      const head = await segment(config.state);
      if (damage === "缺失") await rename(head, file("held"));
      else await cp(head, head + ".duplicate");
      await assert.rejects(host.submit("X", first), { statusCode: 503 });
      // 补回原件也不能让已经保存失败的宿主继续接单。
      if (damage === "缺失") await rename(file("held"), head);
      else await rename(head + ".duplicate", file("extra"));
      await assert.rejects(host.submit("Y", first), { statusCode: 503 });
    } finally {
      await assert.rejects(host.close(), /保存失败/);
    }
    assert.deepEqual(events, []);
    await orders.withHost(async reopened => { assert.equal((await reopened.list(0, 10)).total, 0); });
    assert.equal(await orders.history(), "");
  });
}

const owner = { id: "reserved", owner: "worker" };

async function inspect(host: Host) {
  const view = await host.manage("inspect", {});
  assert("queue" in view);
  return { queue: view.queue, usage: view.usage };
}

async function moveHeld(host: Host) {
  await host.manage("lease", { ...owner, op: "acquire", uses: { cpu: 1 } });
  await host.submitHeld("Q", { tasks: ["c", "d"].map(id => ({ id, run: { $job: { id } } })) });
  const { queue } = await inspect(host);
  const [first, second] = queue.entries.map(row => row.ref);
  assert(first && second);
  await host.manage("reorder", { revision: queue.revision, move: [{ target: second, before: first }] });
}

test("完整快照与连续增量保留同一修订、队序、身份和占用，放行后按改序执行", async () => {
  await using orders = await prepareOrders();
  const moved = await orders.withHost(async host => {
    await moveHeld(host);
    const view = await inspect(host);
    assert.deepEqual(view.queue.entries.map(row => row.ref?.id), ["d", "c"]);
    assert.deepEqual(view.usage, { cpu: 1 });
    await orders.capture();
    return view;
  });
  await readSnapshot(orders.config.state);
  await checkDeltas(orders.captured.state);
  assert.deepEqual(await orders.withHost(inspect), moved);
  await orders.reopen(async host => {
    assert.deepEqual(await inspect(host), moved);
    const { submissionId } = await host.query("Q");
    await host.manage("lease", { ...owner, op: "release" });
    assert.equal(await orders.history(), "", "待激活时不能外发");
    await host.manage("activate", { batchId: "Q", submissionId });
    await done(host, "Q");
    assert.deepEqual((await inspect(host)).usage, { cpu: 0 });
  });
  assert.equal(await orders.history(), "发d;发c;");
});

test("待激活项丢失队首位置时拒绝启动，不能悄悄补回队尾", async () => {
  await using orders = await prepareOrders();
  await orders.withHost(moveHeld);
  const complete = await readSnapshot(orders.config.state);
  // 内核将队首 d 结算出队，宿主计划仍保留两项未结算的位置。
  const incomplete = createScheduler({}, complete.scheduler);
  incomplete.outcomes([{ batchId: "Q", id: "d", ok: false }]);
  assert.deepEqual(incomplete.admissionQueue().entries.map(row => row.id), ["c"]);
  await rejectSnapshot(orders, {
    ...complete.data, scheduler: incomplete.snapshot(),
  }, /未结算.*待绑定位置/);
});

test("排队原调用丢失调度登记时拒绝启动并保留现场", async () => {
  await using orders = await prepareOrders();
  await orders.withHost(moveHeld);
  await orders.withHost(async host => {
    // 仍由外部票占用 CPU，等队首绑定到真实原调用。
    const { submissionId } = await host.query("Q");
    await host.manage("activate", { batchId: "Q", submissionId });
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const view = await host.manage("inspect", {});
      assert("queue" in view);
      if (view.items.some(row => row.batchId === "Q" && row.id === "d")) break;
      await delay(5, undefined, { signal });
    }
  });
  const queued = await readSnapshot(orders.config.state);
  const { entries } = queued.scheduler;
  assert(Array.isArray(entries));
  const head: unknown = entries.find(row => object(row) && row.batchId === "Q" && row.id === "d");
  assert(object(head) && typeof head.key === "string");
  assert.partialDeepStrictEqual(queued.data.calls, [{ callId: head.key, state: { status: "queued" } }]);
  const core = State.restore(queued.state, [], "host");
  core.edit({ remove: [head.key] });
  await rejectSnapshot(orders, {
    ...queued.data,
    scheduler: { ...queued.scheduler, state: core.snapshot(), entries: entries.filter(row => row !== head) },
  }, /排队原调用.*调度登记/);
});
