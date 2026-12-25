import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { instrument } from "./instrument.mjs";

const counts = { shared: 0, reads: 0, structural: 0 };
instrument({ "vendor/scheduler-core/src/relations.ts": [
  ["for (const from of row.needers.keys()) if (get(from).allowed) return true;", `
    if (row.needers.size > 1) globalThis.probe.shared++;
    for (const from of row.needers.keys()) {
      if (row.needers.size > 1) globalThis.probe.reads++;
      if (get(from).allowed) return true;
    }`],
  ["if (removed.has(id)) continue;", "if (removed.has(id)) continue; globalThis.probe.structural++;"],
] }, counts);
const { createRuntime } = await import("../../../../../packages/runtime/core/runtime.ts");
const { createScheduler } = await import("../../../../../packages/runtime/scheduling/scheduler.ts");
const { Relations } = await import("../../../../../vendor/scheduler-core/src/relations.ts");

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
    counts.reads = counts.shared = 0;
    for (let i = 0; i < n; i++) {
      if (i % 2) q.unblock("g", "A");
      else q.block("g", "A");
      assert.equal(q.isPaused("g", "A"), i % 2 === 0);
      const entries = q.admissionQueue().entries;
      assert.deepEqual(entries.map(e => [e.key, e.status, e.reasons.map(r => r.kind)]), [[callId, "pending", ["quota"]]]);
    }
    assert.equal(q.revision, revision);
    assert.equal(counts.shared, n);
    results.push(counts.reads);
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
  console.log({ n, bFirst: await fanIn(n, false), bLast: await fanIn(n, true), ...edits(n) });
}
