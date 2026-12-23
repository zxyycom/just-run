// 同历史调查 retry.mjs 的断线接回、穿插 disk 扩容和逐人退出；只插桩内存源码。
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { instrument } from "../../../docs/records/investigations/_resources/261223-trace-local-scheduling-costs/instrument.mjs";

const counts = {};
const after = (site, code) => [site, site + " " + code];
instrument({
  "src/scheduler.ts": [
    after("const waiting = new Map<string | UsageRetry, Set<() => void>>();",
      "globalThis.probe.indexes = [waiting, retriesByContributor, contributorsByKey];"),
    ["for (const resume of waiting.get(event) ?? []) resume();",
      'for (const resume of waiting.get(event) ?? []) { globalThis.probe[typeof event === "string" ? "direct" : "proof"]++; resume(); }'],
  ],
  "vendor/scheduler-core/src/state.ts": [
    after("for (const [name, amount] of Object.entries(task.uses)) {", "globalThis.probe.pools++;"),
    after("this.#retryFacts.set(candidate, { task, keys: Object.freeze(keys) });", "globalThis.probe.keys += keys.length;"),
  ],
}, counts);
const { createScheduler } = await import("../../../src/scheduler.ts");
const { createRuntime } = await import("../../../src/runtime.ts");

function members() {
  return counts.indexes.map(index => [...index.values()].reduce((n, group) => n + group.size, 0));
}
const live = () => members().reduce((a, b) => a + b, 0);

async function sample(n, interleave, end, p = Math.max(n, 2)) {
  const pools = value => Object.fromEntries(Array.from({ length: p }, (_, i) => ["p" + i, value]));
  const queue = createScheduler({ ...pools(n), disk: n });
  const actions = [], peers = [];
  async function enter(id, owner) {
    const ready = Promise.withResolvers(), done = Promise.withResolvers();
    async function hold(_, ctx) {
      ready.resolve(ctx);
      await done.promise;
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
    const running = run();
    const ctx = await Promise.race([ready.promise, running.then(() => assert.fail("未进入动作"))]);
    const action = { ctx, exit() { done.resolve(); return running; } };
    actions.push(action);
    if (!owner) peers.push(action);
  }
  queue.pauseLimit("p0", true);
  for (let i = 0; i < n; i++) await enter("owner" + i, true);
  for (let i = 0; i < n; i++) await enter("peer" + i, false);
  queue.pauseLimit("p0", false);
  assert.deepEqual(queue.admissionQueue().entries.map(row => row.reasons.map(r => r.kind)), peers.map(() => ["delivery"]));
  if (end === "cut") queue.setLimit("p1", 2);
  const hold = end === "cut" && await queue.hold("extra", { p1: 1 }, new AbortController().signal);
  const listeners = () => peers.reduce((sum, { ctx }) => sum + getEventListeners(ctx.signal, "abort").length, 0);
  const baseline = listeners(), checks = queue.admissionChecks;
  Object.assign(counts, { pools: 0, keys: 0, direct: 0, proof: 0 });
  if (!interleave) for (let i = 1; i < n; i++) queue.setLimit("disk", n + i);
  for (const [i, { ctx }] of peers.entries()) {
    if (interleave && i) queue.setLimit("disk", n + i);
    assert.deepEqual(ctx.setUsage({ p0: 1 }), { ok: false, reasons: [{ name: "p0", scope: "shared", used: 0, limit: n, amount: 1 }] });
  }
  const r = interleave ? n : 1;
  const row = { n, p, r, end, checks: queue.admissionChecks - checks, pools: counts.pools, keys: counts.keys, live: live() };
  assert.deepEqual([row.checks, row.pools, row.keys], [r * n, r * n * p, n * (p + 1)]);
  assert.deepEqual(members(), [3 * n, r * n, n * (p + 1)]);
  queue.setLimit("disk", 3 * n);
  assert.equal(live(), row.live);
  if (end === "exit") {
    const drops = [];
    for (const peer of peers) {
      const before = live();
      await peer.exit();
      drops.push(before - live());
    }
    assert.deepEqual(drops, peers.map((_, i) => i === n - 1 ? 3 + n * (p + 2) : interleave ? 3 + n : 3));
    row.firstLast = [drops[0], drops.at(-1)].join("/");
  } else {
    const waits = peers.map(({ ctx }) => ctx.wait());
    queue.setLimit("p1", end === "cut" ? 3 : n + 1);
    await setImmediate();
    assert.deepEqual([counts.direct, counts.proof, live(), listeners() - baseline], [0, 0, row.live, n]);
    if (end === "cut") {
      queue.setLimit("p1", 1);
      assert.equal(queue.usageRequests()[0].status, "pending");
    } else if (end === "raise") queue.setLimit("p0", 2);
    else assert.equal(queue.cancelUsage("owner0"), "cancelled");
    assert.deepEqual([counts.direct, counts.proof], end === "raise" ? [1, 0] : [0, n]);
    await Promise.all(waits);
    assert.deepEqual([live(), listeners() - baseline], [0, 0]);
    row.grants = peers.filter(({ ctx }) => ctx.setUsage({ p0: 1 }).ok).length;
    assert.deepEqual([row.grants, queue.usage().p0], [1, 1]);
  }
  if (hold) hold.release();
  await Promise.all(actions.map(action => action.exit()));
  assert(counts.indexes.every(index => !index.size));
  assert.equal(listeners(), 0);
  assert(!queue.hasUsage && !queue.admissionQueue().entries.length);
  return row;
}

const rows = [await sample(1, false, "raise"), await sample(1, false, "cut")];
for (const n of [2, 4, 8, 16]) for (const interleave of [false, true]) {
  rows.push(await sample(n, interleave, "cancel"), await sample(n, interleave, "exit"));
}
for (const p of [2, 4]) rows.push(await sample(8, true, "cancel", p));
console.table(rows);
