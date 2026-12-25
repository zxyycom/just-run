import assert from "node:assert/strict";
import { instrument } from "./instrument.mjs";

const counts = { lists: 0, pools: 0, validated: 0, protected: 0, deadlines: 0 };
instrument({
  "vendor/scheduler-core/src/queue.ts": [
    ["row => this.#effective(row)", "row => (globalThis.probe.lists++, this.#effective(row))"],
  ],
  "vendor/scheduler-core/src/state.ts": [
    ["([key, pool]) => [key, { ...pool }]", "([key, pool]) => (globalThis.probe.pools++, [key, { ...pool }])"],
    ['for (const requestId of names(deferred, "deferred")) {',
      'for (const requestId of names(deferred, "deferred")) { globalThis.probe.validated++;'],
    ["delivery.deferred.push(requestId);", "globalThis.probe.protected++; delivery.deferred.push(requestId);"],
  ],
  "packages/runtime/scheduling/scheduler.ts": [
    ["for (const [id, deadline] of deadlines) {", "for (const [id, deadline] of deadlines) { globalThis.probe.deadlines++;"],
  ],
}, counts);
const { createRuntime } = await import("../../../../../packages/runtime/core/runtime.ts");
const { createScheduler } = await import("../../../../../packages/runtime/scheduling/scheduler.ts");
const { State } = await import("../../../../../vendor/scheduler-core/src/state.ts");
const job = (action, id) => ({ id, action, input: id, sources: {} });
const jobs = (action, n) => Array.from({ length: n }, (_, i) => job(action, action + i));
const target = { gpu: 1 };

async function withdraw(ctx, id, timeoutMs) {
  const pending = ctx.requestUsage(target, { id, timeoutMs });
  assert.equal(ctx.cancelUsage(id), "cancelled");
  await assert.rejects(pending, { code: "cancelled" });
}

// 逐批清理与 host.cleanup 使用同一对入口。每轮只在结束后取一次完整调度快照。
async function churn(n, mode) {
  const queue = createScheduler(target);
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(id, ctx) { await withdraw(ctx, id); return id; },
  } }]]), [], queue);
  const schedule = mode === "shared" ? {} : { limits: target };
  let saved, poolRows = 0;
  for (const [i, task] of jobs("work", n).entries()) {
    const batch = mode === "reuse" ? "b0" : "b" + i;
    assert.equal((await runtime.run([task], batch, undefined, schedule))[0].result, task.id);
    if (mode !== "keep") {
      runtime.cleanup(batch);
      queue.disposeBatch(batch);
    }
    saved = queue.snapshot();
    poolRows += Object.keys(saved.state.limits).length - 1;
  }
  const { state } = saved;
  const retained = mode === "keep" ? n : 0;
  assert.equal(state.tasks.length, retained);
  assert.equal(saved.policies.length, retained);
  assert.equal(state.queue.requests.length, retained);
  assert.equal(state.retired.length, n - retained);
  assert.equal(state.queue.retired.length, n - retained);
  assert.equal(state.admission.length, 0);
  const pools = Object.keys(state.limits).length - 1;
  assert.equal(pools, mode === "shared" ? 0 : mode === "reuse" ? 1 : n);
  counts.lists = counts.pools = 0;
  const replay = createScheduler({}, JSON.parse(JSON.stringify(saved)));
  assert.equal(counts.pools, pools + 1);
  assert.equal(counts.lists, retained);
  assert.deepEqual(replay.snapshot(), saved);
  const restored = { listedRequests: counts.lists, readPools: counts.pools };
  counts.lists = counts.pools = 0;
  assert.equal(replay.cancelUsage("work0"), retained ? "cancelled" : "missing");
  if (pools) {
    const local = Object.keys(state.limits).find(key => key.startsWith("batch-"));
    assert(local);
    assert.throws(() => replay.setLimit(local, 1), /未知额度/);
  }
  const ticket = await replay.hold("next", target, new AbortController().signal);
  assert.deepEqual(replay.usage(), target);
  ticket.release();
  assert.deepEqual(replay.usage(), { gpu: 0 });
  assert.deepEqual([counts.lists, counts.pools, replay.admissionChecks], [0, 0, 1]);
  if (!retained) {
    const core = State.restore(state);
    assert.throws(() => core.add({ id: state.retired[0] }), /Duplicate task/);
    core.add({ id: "new" });
    assert.throws(() => core.queueUsage(core.select().result, {}, "work0"), /Duplicate usage request/);
  }
  return { n, mode, retired: state.retired.length, pools, poolRows, ...restored };
}

// 同一份快照：原动作已保存申请号，GPU 暂停。关停后无动作计时器。
async function seed(n) {
  const queue = createScheduler({ gpu: n, disk: n });
  queue.pauseLimit("gpu", true);
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  let waiting = 0;
  const runtime = createRuntime(new Map([["owner", { version: "1", plugin: {
    async default(id, ctx) {
      await ctx.save(id);
      const request = ctx.requestUsage(target, { id, timeoutMs: 1_000_000_000 });
      if (++waiting === n) ready.resolve();
      await request;
      assert.fail("paused");
    },
  } }]]), [], queue);
  const run = runtime.run(jobs("owner", n), "old", controller.signal);
  await Promise.race([ready.promise, run]);
  const saved = { calls: runtime.snapshot(), queue: queue.snapshot() };
  controller.abort("shutdown");
  await assert.rejects(run, /取消/);
  await runtime.drain();
  return saved;
}

async function delivery(saved, n, k, mode) {
  const queue = createScheduler({}, saved.queue);
  const ready = Promise.withResolvers(), attach = Promise.withResolvers();
  let entered = 0;
  const started = [];
  const runtime = createRuntime(new Map([
    ["owner", { version: "1", plugin: { async resume(id, ctx) {
      if (++entered === n) ready.resolve();
      if (mode !== "attached") await attach.promise;
      await ctx.requestUsage(target, { id });
      return id;
    } } }],
    ["disk", { version: "1", uses: { disk: 1 }, plugin: { default(id) { started.push(id); return id; } } }],
  ]), saved.calls, queue);
  const owners = jobs("owner", n);
  const running = runtime.run(owners, "old");
  await Promise.race([ready.promise, running]);
  if (mode === "eligible") queue.pauseLimit("gpu", false);
  const before = queue.snapshot().state.admission;
  assert.deepEqual(before, saved.queue.state.admission);
  const entries = queue.admissionQueue().entries;
  assert.equal(entries.length, n);
  for (const row of entries) {
    assert.equal(row.status, mode === "eligible" ? "pending" : "paused");
    assert.equal(row.reasons.some(r => r.kind === "delivery"), mode !== "attached");
  }
  const checks = queue.admissionChecks;
  counts.validated = counts.protected = 0;
  const peers = jobs("disk", k);
  await runtime.run(peers, "new");
  const cost = { n, k, mode, validated: counts.validated, protected: counts.protected, checks: queue.admissionChecks - checks };
  assert.equal(cost.validated, mode === "attached" ? 0 : n * k);
  assert.equal(cost.protected, mode === "eligible" ? n * k : 0);
  assert.equal(cost.checks, k + cost.protected);
  assert.deepEqual(started, peers.map(task => task.id));
  assert.deepEqual(queue.snapshot().state.admission, before);
  assert.deepEqual(queue.usage(), { gpu: 0, disk: 0 });
  attach.resolve();
  queue.pauseLimit("gpu", false);
  assert.deepEqual((await running).map(row => row.result), owners.map(task => task.id));
  assert.deepEqual(queue.usageRequests().map(row => [row.requestId, row.status]), owners.map(task => [task.id, "granted"]));
  assert.deepEqual(queue.usage(), { gpu: 0, disk: 0 });
  return cost;
}

// 只推进 Date.now；短申请在同一调用栈撤销并拆掉真实计时器，远期原票始终未接回。
async function deadlines(saved, n, short) {
  const real = Date.now;
  let now = real();
  let scanned = 0;
  Date.now = () => now;
  try {
    const queue = createScheduler({}, saved.queue);
    const runtime = createRuntime(new Map([["caller", { version: "1", plugin: {
      async default(_, ctx) {
        for (let i = 0; i < n; i++) {
          await withdraw(ctx, "gone" + i, short ? 60_000 : 1_000_000_000);
          now += 60_000;
          const before = counts.deadlines;
          assert.equal(queue.inspect(new Set(["new"])).length, 1);
          scanned += counts.deadlines - before;
        }
        return null;
      },
    } }]]), saved.calls, queue);
    counts.deadlines = 0;
    await runtime.run([job("caller", "caller")], "new");
    assert.deepEqual(queue.snapshot().deadlines, saved.queue.deadlines);
    assert.equal(scanned, short ? n * n : 0);
    assert.equal(counts.deadlines, scanned);
    now = Math.max(...Object.values(saved.queue.deadlines));
    assert.deepEqual(queue.snapshot().deadlines, {});
    assert.equal(counts.deadlines - scanned, n);
    return { n, short, scanned };
  } finally {
    Date.now = real;
  }
}

const history = [], dispatch = [], expiry = [];
for (const n of [2, 4, 8, 16]) {
  for (const mode of ["keep", "clean", "reuse", "shared"]) history.push(await churn(n, mode));
  const saved = await seed(n);
  for (const mode of ["attached", "paused", "eligible"]) {
    for (const k of [1, n]) dispatch.push(await delivery(saved, n, k, mode));
  }
  for (const short of [false, true]) expiry.push(await deadlines(saved, n, short));
}
console.table(history);
console.table(dispatch);
console.table(expiry);
