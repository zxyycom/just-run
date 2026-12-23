import assert from "node:assert/strict";
import { test } from "node:test";
import { State } from "../../../vendor/scheduler-core/src/state.ts";
import { compileResources } from "../../../vendor/scheduler-core/src/resources.ts";

test("两张原票交替归还再取回，GPU 队首始终凑不齐两份，独立 CPU 项仍能补位", () => {
  const s = new State({ limits: { gpu: 2, cpu: 1 } });
  s.edit({ add: [
    { id: "A", uses: { gpu: 1 } }, { id: "B", uses: { gpu: 1 } }, { id: "head", uses: { gpu: 2 } },
  ] });
  const a = s.select().result, b = s.select().result;
  assert(a && b && a.id === "A" && b.id === "B");
  const before = s.admissionQueue().entries;
  assert.deepEqual(before.map(row => row.id), ["head"]);
  for (const ticket of [a, b]) {
    assert(s.setUsage(ticket, {}).result.ok);
    assert.equal(s.usage().quotas.gpu.used, 1);
    assert.equal(s.admit().delta, null);
    assert(s.setUsage(ticket, { gpu: 1 }).result.ok);
  }
  assert.deepEqual(s.admissionQueue().entries, before);
  for (const ticket of [a, b]) assert.deepEqual(s.get(ticket.id)?.task.uses, { gpu: 1 });

  // 停在这里的是 GPU 队首，不是整个调度器。
  s.add({ id: "independent", uses: { cpu: 1 } });
  const other = s.select().result;
  assert(other && other.id === "independent");
  assert(s.settle(other).result);

  // 只交换中间两步：B 先归还，A 再尝试取回。队首此时确实有资格。
  assert(s.setUsage(a, {}).result.ok);
  assert.equal(s.admit().delta, null);
  assert(s.setUsage(b, {}).result.ok);
  assert.equal(s.setUsage(a, { gpu: 1 }).result.ok, false);
  const head = s.admit().result;
  assert(head && !("requestId" in head) && head.id === "head");
  assert.equal(s.admit().delta, null);
  for (const ticket of [a, b, head]) assert(s.settle(ticket).result);
  assert.equal(s.usage().quotas.gpu.used, 0);
});

test("一张票：在撤销前后提交同一个获配预演，重放后只认胜出的一方", () => {
  for (const cancelFirst of [true, false]) {
    const s = new State({ limits: { cpu: 1, gpu: 1 } });
    s.add({ id: "job", uses: { cpu: 1 } });
    const ticket = s.select().result;
    assert(ticket);
    assert.equal(s.queueUsage(ticket, { gpu: 1 }, "swap").result.status, "pending");
    const base = s.snapshot();
    const grant = s.admit({ preview: true });
    assert(grant?.change.kind === "granted");
    const { delta } = cancelFirst ? s.cancelUsage("swap") : s.apply(grant);
    assert(delta);
    if (cancelFirst) assert.throws(() => s.apply(grant));
    const late = s.cancelUsage("swap");
    assert.equal(late.delta, null);
    assert.equal(late.result?.status, cancelFirst ? "cancelled" : "granted");
    const restored = State.restore(base, [delta]);
    assert.deepEqual(restored.snapshot(), s.snapshot());
    assert.equal(restored.queuedUsage("swap")?.status, cancelFirst ? "cancelled" : "granted");
    assert.deepEqual(restored.get("job")?.task.uses, cancelFirst ? { cpu: 1 } : { gpu: 1 });
    const original = restored.ticket("job", ticket.run);
    assert(original);
    assert(restored.settle(original).result);
    assert.equal(restored.settle(original).result, false);
    assert.deepEqual(Object.values(restored.usage().quotas).map(q => q.used), [0, 0]);
  }
});

test("两张票：菱形资源汇合到同一池，等常驻者释放与降额超限是两回事", () => {
  const limits = { gpu: 2 };
  const resources = { render: { left: 1, right: 1 }, left: { gpu: 1 }, right: { gpu: 1 } };
  const expand = compileResources(limits, resources, { shot: "render" });
  const one = compileResources(limits, resources, { shot: "left" });
  for (const { resolve, gpu } of [{ resolve: expand, gpu: 2 }, { resolve: one, gpu: 1 }]) {
    const demand = resolve({ shot: 1 });
    assert.deepEqual(demand, { gpu });
    const s = new State({ limits });
    s.edit({ add: [{ id: "cache", uses: { gpu: 1 } }, { id: "job" }] });
    const cache = s.select().result, job = s.select().result;
    assert(cache?.id === "cache" && job?.id === "job");
    s.setResident(cache, true);
    assert.equal(s.queueUsage(job, demand, "claim").result.status, "pending");
    if (gpu === 2) {
      assert.equal(s.admit().delta, null);
      assert.deepEqual(s.stalledUsages().map(row => row.reason), ["external"]);
      const cut = State.restore(s.snapshot());
      cut.setLimit("gpu", 1);
      assert.equal(cut.queuedUsage("claim")?.status, "exceeded");
      assert.equal(cut.usage().quotas.gpu.used, 1);
      assert(s.settle(cache).result);
    }
    assert.equal(s.admit().result?.id, "job");
    assert.equal(s.usage().quotas.gpu.used, 2);
    if (gpu === 1) assert(s.settle(cache).result);
    assert(s.settle(job).result);
    assert.equal(s.usage().quotas.gpu.used, 0);
  }
  assert.deepEqual(expand({ shot: 1 }), { gpu: 2 }, "切换映射后再使用原映射仍应计入两条路径");
});

// 前段与后段各 n 项。只改前段需求的分布，总额均为 n(n+1)，且没有一项能用一份启动。
function wakeups(n: number, levels: number) {
  assert(n % levels === 0);
  const s = new State({ limits: { gpu: 2 * n } });
  s.add({ id: "owner", uses: { gpu: 2 * n } });
  const owner = s.select().result;
  assert(owner);
  const large = Array.from({ length: n }, (_, i) => ({
    id: "large" + i, uses: { gpu: n + 2 - levels + 2 * (i % levels) },
  }));
  assert.equal(new Set(large.map(row => row.uses.gpu)).size, levels);
  assert(large.every(row => row.uses.gpu > 1 && row.uses.gpu <= 2 * n));
  assert.equal(large.reduce((sum, row) => sum + row.uses.gpu, 0), n * (n + 1));
  const small = Array.from({ length: n }, (_, i) => ({ id: "small" + i, uses: { gpu: 1 } }));
  s.edit({ add: [...large, ...small] });
  assert.equal(s.admit().delta, null); // 初次空选属于准备阶段，不计入后面的补位。
  const start = s.admissionChecks;
  assert(s.setUsage(owner, { gpu: 2 * n - 1 }).result.ok);
  for (const { id } of small) {
    const ticket = s.admit().result;
    assert(ticket && !("requestId" in ticket) && ticket.id === id);
    assert.equal(s.admit().delta, null); // 同 JR：每次调度都驱动到再无获配。
    assert(s.settle(ticket).result);
  }
  const checks = s.admissionChecks - start;
  assert(s.settle(owner).result);
  for (const { id } of large) {
    const ticket = s.admit().result;
    assert(ticket && !("requestId" in ticket) && ticket.id === id);
    assert(s.settle(ticket).result);
  }
  assert.equal(s.usage().quotas.gpu.used, 0);
  return checks;
}

test("每轮只归还一份，不同大额需求分布下小项依次补位，检查次数受轮数约束", () => {
  const samples = [];
  for (const n of [2, 4, 8, 16]) {
    for (const levels of n === 8 ? [1, 2, 4, 8] : [1, n]) {
      samples.push({ n, levels, checks: wakeups(n, levels) });
    }
  }
  console.table(samples);
  // 本轨迹的调查预算：每轮一次获配和一次空选，各允许检查一个候选；不要求命中特定读数。
  for (const { n, levels, checks } of samples) {
    assert(checks > 0, "未观察到补位检查，请复核计数范围");
    assert(checks <= 2 * n, JSON.stringify({ n, levels, checks }));
  }
});
