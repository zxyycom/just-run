import assert from "node:assert/strict";
import { instrument } from "./instrument.mjs";

const counts = {};
function reset() {
  Object.assign(counts, { tickets: 0, waitSort: 0, owners: 0, comparisons: 0, proofs: 0, probes: 0, edges: 0 });
}
reset();
const after = (site, code) => [site, site + " " + code];
instrument({
  "vendor/scheduler-core/src/queue.ts": [
    after("for (const [id, need] of scope ?? this.#holders) {", "globalThis.probe.tickets++;"),
    ["bucket.sort((a, b) => a.maxHeld - b.maxHeld);",
      "{ globalThis.probe.waitSort += bucket.length; bucket.sort((a, b) => a.maxHeld - b.maxHeld); }"],
  ],
  "vendor/scheduler-core/src/waiting.ts": [
    after("from.outgoing.push(to);", "globalThis.probe.edges++;"),
    after("while (low < high) {", "globalThis.probe.probes++;"),
    ["owners.sort((a, b) => b.amount - a.amount);",
      "globalThis.probe.owners += owners.length; owners.sort((a, b) => (globalThis.probe.comparisons++, b.amount - a.amount));"],
    after("link(ticket, prefixes[Math.max(keep, release) - 1]);",
      "globalThis.probe.proofs++; globalThis.probe.trace?.push([taskId, maxHeld, own, Math.max(keep, release)]);"),
  ],
}, counts);
const { State } = await import("../../../../../vendor/scheduler-core/src/state.ts");

function sample(n, m, weighted) {
  const list = make => Array.from({ length: n }, (_, i) => make(i));
  const pools = amount => Object.fromEntries(Array.from({ length: m }, (_, i) => ["p" + i, amount]));
  const owners = list(i => ({ id: "A" + i, uses: pools(weighted ? 1 + 2 * (i % 2) : 2) }));
  const group = name => list(i => ({ id: name + i, uses: { q: 1 } }));
  const state = new State({ limits: { ...pools(2 * n + 1), q: 2 * n, disk: 1 } });
  state.edit({ add: [...owners, ...group("C"), ...group("B"), { id: "D", uses: { disk: 1 } }] });
  const take = () => state.select().result;
  const a = list(take), c = list(take), b = list(take), disk = take();
  const queue = (t, uses) => state.queueUsage(t, uses, t.id);
  for (const t of a) assert.equal(queue(t, { q: 2 * n }).result.status, "pending");
  for (const t of c) assert.equal(queue(t, pools(1)).result.status, "pending");
  for (const key of Object.keys(pools(1))) state.setLimit(key, 2 * n);

  // 同一份诊断；唯一新增的可完成者只归还 disk。
  reset();
  const stalled = state.stalledUsages();
  assert.deepEqual(stalled.map(r => [r.id, r.reason]), [...a, ...c].map(t => [t.id, "deadlock"]));
  const before = { ...counts };
  assert.equal(queue(disk, {}).result.status, "pending");
  reset();
  assert.deepEqual(state.stalledUsages(), stalled);
  const after = { ...counts };
  assert.deepEqual(after, { ...before, tickets: 2 * (2 * n + 1), waitSort: 2 * n * (m + 1) });
  assert.deepEqual([before.tickets, before.waitSort], [4 * n, 0]);

  // 原修订上 n 张不同票各登记一次。第一张单列，累计值来自真实循环。
  const snapshot = state.snapshot();
  reset();
  let first;
  for (const t of b) {
    const res = queue(t, { p0: 1 });
    assert.equal(res.result.status, "deadlock");
    assert.equal(res.delta, null);
    first ??= { ...counts };
  }
  assert.deepEqual(state.snapshot(), snapshot);
  for (const [key, value] of Object.entries(first)) assert.equal(counts[key], n * value, key);
  assert.deepEqual([first.tickets, first.waitSort, first.owners, first.proofs],
    [2 * n + 1, 0, weighted ? n * m : 0, weighted ? n * m + 1 : 0]);
  assert.equal(first.probes > 0, weighted);
  const series = counts.probes;

  for (const t of [...a, ...b]) state.settle(t);
  for (const t of [...c, disk]) {
    assert.equal(state.admit().result.id, t.id);
    state.settle(t);
  }
  assert(Object.values(state.usage().quotas).every(pool => pool.used === 0));
  return { n, m, weighted, ...first, series, diagBefore: before.waitSort, diagAfter: after.waitSort };
}

const rows = [];
for (const n of [2, 4, 8, 16]) rows.push(sample(n, 1, false), sample(n, 1, true), sample(n, n, true));
console.table(rows);

// 同一池、同一 maxHeld，不能漏掉申请方自己的份额。
const state = new State({ limits: { p: 7, q: 2, t: 1, s: 1, disk: 1 } });
const held = { A: { p: 3, q: 1 }, D: { t: 1 }, C: { disk: 1 }, X: { p: 1, s: 1 }, L: { p: 1 } };
state.edit({ add: Object.entries(held).map(([id, uses]) => ({ id, uses })) });
for (const uses of [{ t: 1 }, { q: 1 }, { p: 2 }, { p: 3 }, { s: 1 }]) {
  const ticket = state.select().result;
  assert.equal(state.queueUsage(ticket, uses, ticket.id).result.status, "pending");
}
state.setLimit("q", 1);
state.setLimit("p", 5);
counts.trace = [];
assert.deepEqual(state.stalledUsages().map(r => r.reason), ["deadlock", "deadlock", "blocked", "blocked", "blocked"]);
assert.deepEqual(counts.trace, [["C", 3, 0, 3], ["X", 3, 1, 1]]);
console.log("id, maxHeld, own, prefix", counts.trace);
