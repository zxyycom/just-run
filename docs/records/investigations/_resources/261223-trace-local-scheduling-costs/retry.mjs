import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { instrument } from "./instrument.mjs";

const counts = {};
const after = (site, code) => [site, site + " " + code];
instrument({
  "packages/runtime/scheduling/scheduler.ts": [
    after("const waiting = new Map<string | UsageRetry, Set<() => void>>();",
      "globalThis.probe.indexes = [waiting, retriesByContributor, contributorsByKey];"),
    after("if (!group?.delete(value)) return;", "if (globalThis.probe.indexes.includes(index)) globalThis.probe.removed++;"),
    ["for (const resume of waiting.get(event) ?? []) resume();",
      'for (const resume of waiting.get(event) ?? []) { globalThis.probe[typeof event === "string" ? "direct" : "proof"]++; resume(); }'],
  ],
  "vendor/scheduler-core/src/state.ts": [
    after("this.#revision = delta.revision;", "globalThis.probe.cache = () => [this.#claims.size, this.#retryFacts?.size ?? 0];"),
    after("for (const [name, amount] of Object.entries(task.uses)) {", "globalThis.probe.pools++;"),
    after("facts.set(candidate, Object.freeze(keys));", "globalThis.probe.keys += keys.length;"),
  ],
}, counts);
const { createScheduler } = await import("../../../../../packages/runtime/scheduling/scheduler.ts");
const { createRuntime } = await import("../../../../../packages/runtime/core/runtime.ts");

function members() {
  return counts.indexes.map(index => [...index.values()].reduce((n, group) => n + group.size, 0));
}
const live = () => members().reduce((a, b) => a + b, 0);

// 动作自己申请再断线，续跑后停在按原号接回前。先让所有人拿到空票。
async function setup(h, p, w, noise) {
  const pools = value => Object.fromEntries(Array.from({ length: p }, (_, i) => ["p" + i, value]));
  const queue = createScheduler({ ...pools(h), ...(noise && { disk: w }) });
  const actions = [];
  async function enter(id, owner = false) {
    const ready = Promise.withResolvers(), end = Promise.withResolvers();
    async function hold(_, ctx) {
      ready.resolve(ctx);
      await end.promise;
      return null;
    }
    const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
      async default(input, ctx) {
        if (!owner) return hold(input, ctx);
        await ctx.save(id);
        await Promise.race([ctx.requestUsage(pools(1), { id }), Promise.reject(new Error("断线"))]);
      },
      resume: hold,
    } }]]), [], queue);
    const run = () => runtime.run([{ id, action: "work", input: id, sources: {} }], id);
    if (owner) await assert.rejects(run(), /断线/);
    const done = run();
    const ctx = await Promise.race([ready.promise, done.then(() => assert.fail("动作未进入"))]);
    const action = { ctx, exit() { end.resolve(); return done; } };
    actions.push(action);
    return action;
  }
  queue.pauseLimit("p0", true);
  for (let i = 0; i < h; i++) await enter("owner" + i, true);
  const peers = [];
  for (let i = 0; i < w; i++) peers.push(await enter("peer" + i));
  const disk = noise === "usage" ? await enter("disk") : undefined;
  queue.pauseLimit("p0", false);
  assert.deepEqual(queue.admissionQueue().entries.map(row => row.reasons.map(r => r.kind)), Array.from({ length: h }, () => ["delivery"]));
  const listeners = () => peers.reduce((n, { ctx }) => n + getEventListeners(ctx.signal, "abort").length, 0);
  const baseline = listeners();
  Object.assign(counts, { pools: 0, keys: 0, removed: 0, direct: 0, proof: 0 });
  return {
    queue, peers, disk: disk?.ctx, signals: () => listeners() - baseline,
    async close() {
      await Promise.all(actions.map(action => action.exit()));
      assert(counts.indexes.every(index => !index.size));
      assert.equal(listeners(), 0);
      assert(!queue.hasUsage && !queue.admissionQueue().entries.length);
    },
  };
}

function denied(limit) {
  return { ok: false, reasons: [{ name: "p0", scope: "shared", used: 0, limit, amount: 1 }] };
}

// 只有原票要 p1。第二组另用一张在途票持有 p1，降额后原申请未超限但不再能获配。
async function auxiliary(occupied) {
  const { queue, peers: [{ ctx }], disk, close } = await setup(1, 2, 1, occupied ? "usage" : undefined);
  if (occupied) {
    queue.setLimit("p1", 2);
    assert(disk.setUsage({ p1: 1 }).ok);
  }
  const results = [];
  async function take() {
    for (;;) {
      const result = ctx.setUsage({ p0: 1 });
      results.push(result);
      if (result.ok) return;
      await ctx.wait();
    }
  }
  const done = take();
  assert.deepEqual(results, [denied(1)]);
  queue.setLimit("p1", occupied ? 3 : 2);
  await setImmediate();
  assert.deepEqual(results, [denied(1), denied(1)]);
  assert.deepEqual([counts.direct, counts.proof], [0, 1]);
  assert.equal(queue.usage().p0, 0);
  if (occupied) {
    queue.setLimit("p1", 1);
    assert.equal(queue.usageRequests()[0].status, "pending");
  } else queue.setLimit("p0", 2);
  await done;
  assert.deepEqual(results, [denied(1), denied(1), { ok: true }]);
  assert.equal(queue.usage().p0, 1);
  const row = { occupied, afterRaise: results[1].ok, then: occupied ? "cut p1" : "raise p0",
    direct: counts.direct, proof: counts.proof, grant: results[2].ok };
  assert.deepEqual([row.direct, row.proof], occupied ? [0, 2] : [1, 1]);
  await close();
  return row;
}

async function dense(n, noise, interleave, { exit = false, p = n } = {}) {
  const { queue, peers, disk, signals, close } = await setup(n, p, n, noise);
  function change(i) {
    if (noise === "limit") queue.setLimit("disk", n + i);
    else if (noise === "usage") assert(disk.setUsage({ disk: i }).ok);
    else queue.pauseLimit("disk", Boolean(i % 2));
  }
  const start = queue.revision, checks = queue.admissionChecks;
  const versions = new Set();
  if (!interleave) for (let i = 1; i < n; i++) change(i);
  for (const [i, { ctx }] of peers.entries()) {
    if (interleave && i) change(i);
    versions.add(queue.revision);
    assert.deepEqual(ctx.setUsage({ p0: 1 }), denied(n));
  }
  const r = versions.size;
  const row = { n, p, noise, interleave, commits: queue.revision - start, r, checks: queue.admissionChecks - checks,
    pools: counts.pools, keys: counts.keys, members: members().join("/"), live: live() };
  assert.equal(row.commits, noise === "pause" ? 0 : n - 1);
  assert.equal(r, interleave && row.commits ? n : 1);
  assert.deepEqual([row.checks, row.pools, row.keys], [r * n, r * n * p, r * n * (p + 1)]);
  assert.deepEqual(members(), [3 * n, r * n, r * n * (p + 1)]);
  assert.deepEqual([signals(), counts.removed], [n, 0]);
  assert.deepEqual(counts.cache(), [1, n]);
  queue.setLimit("disk", 3 * n);
  assert.deepEqual(counts.cache(), [0, 0]);
  assert.equal(live(), row.live);

  if (exit) {
    const drops = [];
    for (const peer of peers) {
      const before = counts.removed;
      await peer.exit();
      drops.push(counts.removed - before);
    }
    row.exitFirstLast = [drops[0], drops.at(-1)].join("/");
    assert.deepEqual(drops, peers.map((_, i) => r === 1 && i < n - 1 ? 3 : 3 + n * (p + 2)));
    assert.deepEqual([counts.removed, live()], [row.live, 0]);
  } else {
    // 提高竞争者的辅助池容量，不会使它失去资格；仍然命中竞争依据。
    const waits = peers.map(({ ctx }) => ctx.wait());
    queue.setLimit("p1", n + 1);
    assert.deepEqual([counts.removed, live(), signals()], [row.live, 0, 0]);
    assert.deepEqual([counts.direct, counts.proof], [0, n]);
    await Promise.all(waits);
    const before = queue.admissionChecks;
    for (const { ctx } of peers) assert.deepEqual(ctx.setUsage({ p0: 1 }), denied(n));
    row.rechecks = queue.admissionChecks - before;
    row.rebuilt = live();
    assert.deepEqual([row.rechecks, row.rebuilt], [n, 3 * n + n * (p + 2)]);
    const retry = peers.map(({ ctx }) => ctx.wait());
    assert.equal(queue.cancelUsage("owner0"), "cancelled");
    await Promise.all(retry);
    assert.deepEqual([queue.usage().p0, live(), signals()], [0, 0, 0]);
    row.grants = peers.filter(({ ctx }) => ctx.setUsage({ p0: 1 }).ok).length;
    assert.deepEqual([row.grants, queue.usage().p0], [1, 1]);
  }
  await close();
  return row;
}

// 同一个动作主动再试。先启动 wait 后走别的分支，不等于取消仍未返回的 wait。
async function solo(n, overlap) {
  const { queue, peers: [peer], signals, close } = await setup(1, 1, 1, "limit");
  const checks = queue.admissionChecks;
  const waits = [];
  for (let i = 0; i < n; i++) {
    if (i) queue.setLimit("disk", i + 1);
    assert.deepEqual(peer.ctx.setUsage({ p0: 1 }), denied(1));
    if (overlap) {
      const wait = peer.ctx.wait();
      waits.push(wait);
      assert.equal(await Promise.race([wait, setImmediate("other")]), "other");
    }
  }
  const row = { n, overlap, checks: queue.admissionChecks - checks, removed: counts.removed, live: live(), signals: signals() };
  const pending = overlap ? n : 1;
  assert.deepEqual([row.checks, row.removed, row.live, row.signals], [n, 6 * (n - pending), 6 * pending, pending]);
  if (!overlap) waits.push(peer.ctx.wait());
  assert.equal(queue.cancelUsage("owner0"), "cancelled");
  await Promise.all(waits);
  assert.deepEqual([counts.removed, live(), signals()], [6 * n, 0, 0]);
  assert(peer.ctx.setUsage({ p0: 1 }).ok);
  await close();
  return row;
}

const rows = [], single = [];
for (const n of [2, 4, 8, 16]) {
  for (const interleave of [false, true]) {
    rows.push(await dense(n, "limit", interleave), await dense(n, "limit", interleave, { exit: true }));
    rows.push(await dense(n, "usage", interleave));
  }
  rows.push(await dense(n, "pause", true));
  if (n <= 8) single.push(await solo(n, false), await solo(n, true));
}
for (const p of [2, 4]) rows.push(await dense(8, "limit", true, { p }));
console.table(rows);
console.table(single);
console.table([await auxiliary(false), await auxiliary(true)]);
