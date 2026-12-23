// 在本目录运行 node registration-diff.ts。只需本地子模块中的 219cf0d 和工作树。
import assert from "node:assert/strict";
import { State, type Ticket, type Uses } from "../../../vendor/scheduler-core/src/state.ts";
import { loadCore } from "./registration-baseline.ts";

const { State: Baseline } = await loadCore();
assert.notEqual(Baseline, State);
let cases = 0, steps = 0;

function observe(s: State) {
  return {
    queue: s.admissionQueue(), stalled: s.stalledUsages(), next: s.admit({ preview: true }),
    usage: s.usage(), records: s.queuedUsages(), snapshot: s.snapshot(),
  };
}

// 只由基线签发初次票，之后不再生成随机 run；原票、增量身份与快照摘要都可直接比较。
function scenario(limits: Uses, holdings: Record<string, Uses>) {
  cases++;
  const before = new Baseline({ limits });
  const runs = new Map<string, string>();
  for (const [id, uses] of Object.entries(holdings)) {
    before.add({ id, uses });
    const ticket = before.select().result;
    assert(ticket?.id === id);
    runs.set(id, ticket.run);
  }
  const restore = () => State.restore(JSON.parse(JSON.stringify(before.snapshot())));
  const live = restore();
  return function step<T>(act: (s: State, ticket: (id: string) => Ticket) => T) {
    function run(s: State) {
      return act(s, id => {
        const ticket = s.ticket(id, runs.get(id)!);
        assert(ticket, id);
        return ticket;
      });
    }
    // 连续提交暴露索引残留；从同一操作前的旧快照再做一次，暴露重建遗漏。
    const recovered = restore();
    const result = run(before);
    const expected = observe(before);
    for (const s of [live, recovered]) {
      assert.deepEqual(run(s), result);
      assert.deepEqual(observe(s), expected);
    }
    steps++;
    return result;
  };
}

// D 自持 1 份，另三票分持 2、2、1。净增 2 时末票不能改变分配，净增 1 或 3 时可以。
for (const increase of [1, 2, 3]) {
  const step = scenario({ p: 9, q: 1 }, { A: { p: 2 }, B: { p: 2 }, C: { p: 1 }, D: { p: 1, q: 1 } });
  step((s, t) => s.queueUsage(t("A"), { q: 1 }, "A"));
  step((s, t) => s.queueUsage(t("B"), { q: 1 }, "B"));
  step((s, t) => s.queueUsage(t("D"), { p: 1 + increase }, "D"));
  step(s => s.setLimit("p", 6));
  const claim = step((s, t) => s.queueUsage(t("C"), { q: 1 }, "C"));
  assert.equal(claim.result.status, increase === 2 ? "pending" : "deadlock");
  if (increase === 2) step(s => s.cancelUsage("C"));
  step((s, t) => s.settle(t("A"), false));
  step((s, t) => s.setUsage(t("C"), {}));
  assert.equal(step(s => s.admit()).result?.id, "D");
  assert.equal(step(s => s.admit()).result?.id, "B");
}

// C 先查 p 不缺，再沿 q 找到 B；B 要的 p 更多，必须重新判断才看得到 B → A → C。
{
  const step = scenario({ p: 2, q: 1, x: 1 }, { A: { p: 1 }, B: { q: 1 }, C: { x: 1 } });
  step((s, t) => s.queueUsage(t("A"), { x: 1 }, "A"));
  step((s, t) => s.queueUsage(t("B"), { p: 2 }, "B"));
  step(s => s.pauseUsage("B"));
  const claim = step((s, t) => s.queueUsage(t("C"), { p: 1, q: 1 }, "C"));
  assert.equal(claim.result.status, "deadlock");
  assert.equal(step((s, t) => s.queueUsage(t("C"), { p: 3 }, "C")).result.status, "exceeded");
  step(s => s.setLimit("p", 3)); // 假定 B 可恢复后，能依次消除 B、C 和 A。
  assert.equal(step((s, t) => s.queueUsage(t("C"), { p: 1, q: 1 }, "C")).result.status, "pending");
  step(s => s.setLimit("p", 1)); // 暂停的 B 超限离队，原占用仍在。
  step(s => s.cancelUsage("A"));
  step((s, t) => s.queueUsage(t("A"), {}, "A2"));
  assert.equal(step(s => s.admit()).result?.id, "A");
  assert.equal(step(s => s.admit()).result, null);
  step((s, t) => s.settle(t("B"), false));
  assert.equal(step(s => s.admit()).result?.id, "C");
}

// 原本可自行释放的 spare 等量转给常驻 R：实账总量不变，B 从可登记变为拒绝。
{
  const step = scenario({ cpu: 1, gpu: 2 }, {
    A: { cpu: 1 }, B: { gpu: 1 }, spare: { gpu: 1 }, R: {}, empty: {},
  });
  step((s, t) => s.setResident(t("R"), true));
  step((s, t) => s.queueUsage(t("A"), { gpu: 1 }, "A"));
  assert.equal(step((s, t) => s.setUsage(t("R"), { gpu: 1 })).result.ok, false);
  step((s, t) => {
    const prior = s.snapshot();
    const preview = s.queueUsage(t("B"), { cpu: 1 }, "B", { preview: true });
    assert(preview);
    assert.deepEqual(s.snapshot(), prior);
    const transfer = s.setUsage([{ ticket: t("R"), uses: { gpu: 1 } }, { ticket: t("spare"), uses: {} }]);
    assert(transfer.result.ok);
    assert.throws(() => s.apply(preview), /unused preview/);
    return { preview, transfer };
  });
  assert.equal(step((s, t) => s.queueUsage(t("B"), { cpu: 1 }, "B")).result.status, "deadlock");
  step((s, t) => s.setResident(t("R"), false));
  assert.equal(step((s, t) => s.queueUsage(t("B"), { cpu: 1 }, "B")).result.status, "pending");
  step((s, t) => s.setResident(t("R"), true));
  step((s, t) => s.queueUsage(t("empty"), { gpu: 1 }, "empty"));
  step(s => s.control({ pause: ["A"] }));
  step(s => s.pauseUsage("A"));
  step(s => s.control({ resume: ["A"] }));
  step((s, t) => s.settle(t("R"), false));
  assert.equal(step(s => s.admit()).result?.id, "empty");
  step(s => s.resumeUsage("A"));
  step((s, t) => s.settle(t("empty")));
  assert.equal(step(s => s.admit()).result?.id, "A");
  assert.equal(step(s => s.admit()).result?.id, "B");
}

// 降额形成 A ↔ B。C 等 D 会闭第二个环；C 只等 A 可入队，按指定位置先于 B 竞争。
{
  const step = scenario({ a: 1, b: 2, c: 1, d: 1 }, { A: { a: 1 }, B: { b: 1 }, C: { c: 1 }, D: { d: 1 } });
  step((s, t) => s.queueUsage(t("A"), { b: 1 }, "A"));
  step((s, t) => s.queueUsage(t("B"), { a: 1 }, "B"));
  step(s => s.setLimit("b", 1));
  step((s, t) => s.queueUsage(t("D"), { c: 1, a: 1 }, "D"));
  assert.equal(step((s, t) => s.queueUsage(t("C"), { d: 1 }, "C")).result.status, "deadlock");
  step((s, t) => s.queueUsage(t("C"), { a: 1 }, {
    requestId: "C", revision: s.revision, before: { kind: "usage", ...t("B"), requestId: "B" },
  }));
  step((s, t) => s.settle(t("A"), false));
  assert.equal(step(s => s.admit(undefined, ["C"])).result, null);
  for (const id of ["C", "B", "D"]) {
    assert.equal(step(s => s.admit()).result?.id, id);
    step((s, t) => s.settle(t(id)));
  }
}

console.log({ cases, steps, continuous: steps, fromBaselineSnapshot: steps });
