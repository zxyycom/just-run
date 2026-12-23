import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { instrument } from "../../../docs/records/investigations/_resources/261223-trace-local-scheduling-costs/instrument.mjs";

// 沿用原调查的 JR 输入；计固定图对共享工作的上游读取、位置复制及改图求值。
const counts = {};
function reset() { Object.assign(counts, { shared: 0, reads: 0, copies: 0, structural: 0 }); }
reset();
const after = (anchor, field) => [anchor, anchor + " if (row.needers.size > 1) globalThis.probe." + field + "++;"];
instrument({ "vendor/scheduler-core/src/relations.ts": [
  after("function permitted(id: string, row: Position) {", "shared"),
  after("row = { ...get(id) };", "copies"),
  ...["get(supporter).allowed", "get(from).allowed"].map(site =>
    [site, "(row.needers.size > 1 && globalThis.probe.reads++, " + site + ")"]),
  ["if (removed.has(id)) continue;", "if (removed.has(id)) continue; globalThis.probe.structural++;"],
] }, counts);
const { createRuntime } = await import("../../../src/runtime.ts");
const { createScheduler } = await import("../../../src/scheduler.ts");
const { Relations } = await import("../../../vendor/scheduler-core/src/relations.ts");

// B 总是最先引用共享工作；只改变它在位置创建顺序中的名次。
async function fanIn(n, bLast) {
  const others = Array.from({ length: n - 2 }, (_, i) => "p" + i);
  const ids = bLast ? [...others, "A", "B"] : ["B", ...others, "A"];
  const tasks = ids.map(id => ({ id, input: id, action: "work", sources: {} }));
  const queue = createScheduler({ gpu: 1 });
  const gpu = await queue.hold("block", { gpu: 1 }, new AbortController().signal);
  const gate = Promise.withResolvers();
  let runs = 0;
  const registry = new Map([["work", { version: "1", uses: { gpu: 1 }, plugin: {
    async key(id) { if (id !== "B") await gate.promise; return "one"; },
    default(id) { runs++; return id; },
  } }]]);
  const runtime = createRuntime(registry, [], queue);
  queue.check(tasks, registry, "g", {});
  queue.stage("g", tasks, {});
  const running = runtime.run(tasks, "g");
  await setImmediate();
  gate.resolve();
  await setImmediate();
  const calls = runtime.snapshot();
  assert.equal(calls.length, 1);
  const [{ callId, origin, positions }] = calls;
  assert.equal(origin.path[1], "B");
  assert.equal(Object.keys(positions).length, n);
  assert.equal(runs, 0);
  for (const id of others) queue.block("g", id);
  const restored = createScheduler({}, queue.snapshot());
  assert.deepEqual(restored.snapshot(), queue.snapshot());
  const results = [];
  for (const q of [queue, restored]) {
    const revision = q.revision;
    reset();
    for (let i = 0; i < n; i++) {
      if (i % 2) q.unblock("g", "A");
      else q.block("g", "A");
      assert.equal(q.isPaused("g", "A"), i % 2 === 0);
      const entries = q.admissionQueue().entries;
      assert.deepEqual(entries.map(e => [e.key, e.status, e.reasons.map(r => r.kind)]), [[callId, "pending", ["quota"]]]);
    }
    assert.equal(q.revision, revision);
    assert.equal(counts.shared, n);
    results.push([counts.reads, counts.copies]);
  }
  assert.deepEqual(queue.snapshot(), restored.snapshot());
  for (const q of [queue, restored]) {
    q.block("g", "A");
    q.block("g", "B");
    assert.equal(q.admissionQueue().entries[0].status, "paused");
  }
  assert.deepEqual(queue.snapshot(), restored.snapshot());
  for (const id of ids) queue.unblock("g", id);
  gpu.release();
  assert.deepEqual((await running).map(row => row.result), ids.map(() => "B"));
  assert.equal(runs, 1);
  assert.equal(queue.usage().gpu, 0);
  return results;
}

// B 一直暂停，或 A、B 在同一次控制中轮流成为唯一支持者。
function switching(n, alternate) {
  const graph = new Relations();
  const middle = Array.from({ length: n - 2 }, (_, i) => "p" + i);
  const ids = [...middle, "A", "B"];
  graph.edit({
    add: [...ids.map(id => ({ id })), { id: "W", onDemand: true }],
    needs: ids.map(from => ({ from, to: "W" })),
    holds: [...middle, "B"].map(id => ({ id, source: "manual" })),
  });
  reset();
  for (let i = 0; i < n; i++) {
    const holds = [{ id: "A", source: "manual", remove: i % 2 === 1 }];
    if (alternate) holds.push({ id: "B", source: "manual", remove: i % 2 === 0 });
    const change = graph.edit({ holds });
    assert.equal(graph.allowed("W"), alternate || i % 2 === 1);
    assert.equal(change.changed.includes("W"), !alternate);
  }
  assert.equal(counts.shared, n);
  return [counts.reads, counts.copies];
}

function edits(n) {
  const chain = Array.from({ length: n }, (_, i) => "w" + i);
  const edge = { from: "A", to: chain[0] };
  const g = new Relations();
  g.edit({ add: [{ id: "A" }, { id: "X" }, ...chain.map(id => ({ id, onDemand: true }))],
    needs: [{ ...edge, source: "old" }, ...chain.slice(1).map((to, i) => ({ from: chain[i], to }))] });
  const saved = g.snapshot();
  const drop = { ...edge, source: "old", remove: true }, add = { ...edge, source: "new" };
  // 端点与最终来源都相同，唯一变量是同一次编辑内的记录次序。
  const swap = [];
  let final;
  for (const needs of [[add, drop], [drop, add]]) {
    const graph = Relations.restore(saved);
    counts.structural = 0;
    const result = graph.edit({ needs });
    assert.deepEqual(result.changed, []);
    assert.deepEqual(graph.demands("A"), [add]);
    assert(chain.every(id => graph.allowed(id)));
    swap.push(counts.structural);
    final ??= graph.snapshot();
    assert.deepEqual(graph.snapshot(), final);
  }

  // 已有端点对加来源，或用另一需求方临时接入链尾、链首。每组都先加入再离开。
  const attach = [];
  for (const need of [add, { from: "X", to: chain.at(-1) }, { from: "X", to: chain[0] }]) {
    const graph = Relations.restore(saved);
    counts.structural = 0;
    for (const row of [need, { ...need, remove: true }]) {
      assert.deepEqual(graph.edit({ needs: [row] }).changed, []);
      assert(chain.every(id => graph.allowed(id)));
    }
    assert.deepEqual(graph.snapshot(), { ...saved, revision: saved.revision + 2 });
    attach.push(counts.structural);
  }
  return { swap, attach };
}

for (const n of [2, 4, 8, 16]) {
  const row = { n, bFirst: await fanIn(n, false), bLast: await fanIn(n, true),
    bPaused: switching(n, false), alternate: switching(n, true), ...edits(n) };
  assert.deepEqual(row.swap, [0, 0]);
  assert.deepEqual(row.attach, [0, 2, 2 * n]);
  console.log(JSON.stringify(row));
}
