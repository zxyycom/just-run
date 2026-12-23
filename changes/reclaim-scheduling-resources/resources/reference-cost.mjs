// 固定清理一个任务及一份申请，只增加另一张票的历史。仅在内存中替换两张表。
import assert from "node:assert/strict";
import { instrument } from "../../../docs/records/investigations/_resources/261223-trace-local-scheduling-costs/instrument.mjs";

let measuring;
class History extends Map {
  get(id) {
    if (measuring) {
      measuring.reads++;
      if (id.startsWith("old-")) measuring.oldReads++;
    }
    return super.get(id);
  }
  values() { if (measuring) measuring.scans++; return super.values(); }
  keys() { if (measuring) measuring.scans++; return super.keys(); }
  entries() { if (measuring) measuring.scans++; return super.entries(); }
  [Symbol.iterator]() { if (measuring) measuring.scans++; return super[Symbol.iterator](); }
  forEach(...args) { if (measuring) measuring.scans++; return super.forEach(...args); }
}

const probe = { History };
instrument({
  "vendor/scheduler-core/src/queue.ts": [
    ["#history = new Map<string, Registration>();", "#history = new globalThis.probe.History();"],
    ["#historyRefs = new Map<string, number>();", "#historyRefs = globalThis.probe.refs = new Map();"],
  ],
}, probe);
const { State } = await import("../../../vendor/scheduler-core/src/state.ts");

for (const n of [0, 2, 4, 8, 16]) {
  const s = new State({ limits: { shared: 1, local: 1 } });
  s.add({ id: "other" });
  const old = s.select().result;
  for (let i = 0; i < n; i++) s.recordCancellation(old, { shared: 1 }, "old-" + i);
  s.add({ id: "new", uses: { local: 1 } });
  const target = s.select().result;
  s.recordCancellation(target, { local: 1, shared: 1 }, "mine");
  s.settle(target);
  assert.equal(probe.refs.get("shared"), n + 1);
  assert.equal(probe.refs.get("local"), 1);

  measuring = { scans: 0, oldReads: 0, reads: 0 };
  s.cleanup({ ids: ["new"], limits: ["local"] });
  const cost = { ...measuring };
  assert.deepEqual(cost, { scans: 0, oldReads: 0, reads: 2 }); // 校验和发布各读一次自己的回执
  assert.equal(probe.refs.has("local"), false);
  assert.equal(probe.refs.get("shared") ?? 0, n);
  assert.equal(s.usage().quotas.local, undefined);

  // 正对照：主动列出全部历史、按号查询，确认计数能看见这两条路径。
  assert.equal(s.queuedUsages().length, n);
  s.queuedUsage("old-0");
  assert.equal(measuring.scans, 1);
  assert.equal(measuring.oldReads, 1);
  measuring = undefined;
  s.settle(old);
  s.cleanup(["other"]);
  assert.equal(probe.refs.size, 0);
  console.log({ n, ...cost, remainingCounters: probe.refs.size });
}
