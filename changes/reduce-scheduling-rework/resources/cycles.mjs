import assert from "node:assert/strict";
import { instrument } from "../../../docs/records/investigations/_resources/261223-trace-local-scheduling-costs/instrument.mjs";

// 与原调查相同的输入和计数位置；不改动原调查脚本。
const counts = {};
function reset() { Object.assign(counts, { tickets: 0, probes: 0, edges: 0, waitSort: 0 }); }
reset();
const after = (site, key) => [site, site + " globalThis.probe." + key + "++;"];
const sort = "bucket.sort((a, b) => a.maxHeld - b.maxHeld);";
instrument({
  "vendor/scheduler-core/src/queue.ts": [
    after("for (const [id, need] of scope ?? this.#holders) {", "tickets"),
    [sort, "{ globalThis.probe.waitSort += bucket.length; " + sort + " }"],
  ],
  "vendor/scheduler-core/src/waiting.ts": [
    after("while (low < high) {", "probes"),
    after("from.outgoing.push(to);", "edges"),
  ],
}, counts);
const { State } = await import("../../../vendor/scheduler-core/src/state.ts");

function sample(n, m, weighted) {
  const group = (name, uses) => Array.from({ length: n }, (_, i) => ({ id: name + i, uses: uses(i) }));
  const pools = amount => Object.fromEntries(Array.from({ length: m }, (_, i) => ["p" + i, amount]));
  const state = new State({ limits: { ...pools(2 * n + 1), q: 2 * n, disk: 1 } });
  state.edit({ add: [
    ...group("A", i => pools(weighted ? 1 + 2 * (i % 2) : 2)),
    ...group("C", () => ({ q: 1 })), ...group("B", () => ({ q: 1 })), { id: "D", uses: { disk: 1 } },
  ] });
  const take = () => Array.from({ length: n }, () => state.select().result);
  const a = take(), c = take(), b = take(), disk = state.select().result;
  const queue = (t, uses) => state.queueUsage(t, uses, t.id);
  for (const t of a) assert.equal(queue(t, { q: 2 * n }).result.status, "pending");
  for (const t of c) assert.equal(queue(t, pools(1)).result.status, "pending");
  for (const key of Object.keys(pools(1))) state.setLimit(key, 2 * n);

  const stalled = state.stalledUsages();
  assert.deepEqual(stalled.map(r => [r.id, r.reason]), [...a, ...c].map(t => [t.id, "deadlock"]));
  assert.equal(queue(disk, {}).result.status, "pending");
  reset();
  assert.deepEqual(state.stalledUsages(), stalled);
  const diagSort = counts.waitSort;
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
  assert.deepEqual([first.tickets, first.waitSort], [2 * n + 1, 0]);
  const series = counts.probes;
  for (const t of [...a, ...b]) state.settle(t);
  for (const t of [...c, disk]) {
    assert.equal(state.admit().result.id, t.id);
    state.settle(t);
  }
  assert(Object.values(state.usage().quotas).every(pool => pool.used === 0));
  return { n, m, weighted, ...first, series, diagSort };
}
console.table([2, 4, 8, 16].flatMap(n => [sample(n, 1, false), sample(n, 1, true), sample(n, n, true)]));

// 首次归还仍不足。第二次归还后 C、D、B 连锁完成，三个短缺只排序一次。
const s = new State({ limits: { p: 6 } });
s.edit({ add: ["A", "E", "B", "C", "D"].map(id => ({ id, uses: { p: 1 } })) });
for (const amount of [0, 0, 6, 4, 5]) {
  const t = s.select().result;
  assert.equal(s.queueUsage(t, amount ? { p: amount } : {}, t.id).result.status, "pending");
}
reset();
assert.deepEqual(s.stalledUsages(), []);
assert.equal(counts.waitSort, 3);
for (const id of ["A", "E", "C", "D", "B"]) {
  const grant = s.admit().result;
  assert.equal(grant.id, id);
  s.settle(s.ticket(id, grant.run));
}
assert.equal(s.usage().quotas.p.used, 0);
