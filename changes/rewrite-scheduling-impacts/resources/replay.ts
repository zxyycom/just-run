import assert from "node:assert/strict";
import { deltaFor } from "../../../vendor/scheduler-core/src/delta.ts";
import { State } from "../../../vendor/scheduler-core/src/state.ts";

// C 等 D；D 等 C 和旧环中的 A。只有 E 可能因单独归还 C 而获配。
for (const other of ["未登记", "空手等待", "持票等待"]) {
  const state = new State({ limits: { a: 1, b: 2, c: 1, d: 1, e: 1 } });
  const [a, b, c, d, e] = ["A", "B", "C", "D", "E"].map(id => {
    const uses = id === "E" && other === "空手等待" ? {} : { [id.toLowerCase()]: 1 };
    state.add({ id, uses });
    const ticket = state.select().result;
    assert(ticket?.id === id);
    return ticket;
  });
  assert.equal(state.queueUsage(a, { b: 1 }, "A").result.status, "pending");
  assert.equal(state.queueUsage(b, { a: 1 }, "B").result.status, "pending");
  state.setLimit("b", 1);
  assert.equal(state.queueUsage(d, { a: 1, c: 1 }, "D").result.status, "pending");
  if (other !== "未登记") assert.equal(state.queueUsage(e, { c: 1 }, "E").result.status, "pending");

  const before = state.snapshot();
  const live = state.queueUsage(c, { d: 1 }, "C");
  assert.equal(live.result.status, "deadlock");
  assert.equal(live.delta, null);
  assert.deepEqual(state.snapshot(), before);

  // 构造同一修订上的 v2 登记，比较兼容判据；并非运行旧版写入器。
  const change = { kind: "queued", requestId: "C", ...c, uses: { d: 1 } } as const;
  const delta = deltaFor(before.revision, before.identity, change, false);
  if (other === "持票等待") assert.throws(() => State.restore(before, [delta]), /empty state transition/);
  else assert.equal(State.restore(before, [delta]).pendingUsage("C")?.status, "pending");
}
