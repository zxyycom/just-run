import assert from "node:assert/strict";
import { test } from "node:test";
import type { Context, Quotas } from "../../../src/model.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { createScheduler } from "../../../src/scheduler.ts";
import { State } from "../../../vendor/scheduler-core/src/state.ts";

function start(state: State, id: string, uses: Quotas = {}) {
  state.add({ id, uses });
  const ticket = state.select().result;
  assert(ticket && ticket.id === id);
  return ticket;
}

test("没有发票不一定没有提交；真正的空选也不能代替立即尝试", () => {
  const legacy = new State({ limits: { gpu: 0 } });
  legacy.edit({ add: [{ id: "large", uses: { gpu: 1 } }, { id: "free" }] });
  const first = legacy.admit();
  assert.equal(first.result, null);
  assert.equal(first.delta?.change.kind, "initialExceeded");
  assert.equal(legacy.admit().result?.id, "free");

  for (const cpuFirst of [true, false]) {
    const s = new State({ limits: { cpu: 1, gpu: 1 } }, "host");
    const a = start(s, "A"), d = start(s, "D"), b = start(s, "B");
    for (const t of cpuFirst ? [a, d] : [d, a]) {
      const target: Quotas = t === a ? { cpu: 1 } : { cpu: 1, gpu: 1 };
      assert.equal(s.queueUsage(t, target, t.id).result.status, "pending");
    }
    const deferred = ["A", "D"];
    const saved = s.snapshot();
    assert.equal(s.admit(undefined, deferred).delta, null);
    const attempt = s.setUsage(b, { gpu: 1 });
    assert(!attempt.result.ok && attempt.result.reasons[0].queued === 1);
    assert.deepEqual(s.snapshot(), saved);
    const queued = s.queueUsage(b, { gpu: 1 }, "B");
    const next = s.admit(undefined, deferred);
    assert.equal(next.result?.id, cpuFirst ? "B" : undefined);
    if (cpuFirst) {
      assert(next.delta?.change.kind === "granted");
      assert.deepEqual(next.delta.change.deferred, ["A"]);
    } else assert.equal(next.delta, null);
    const deltas = [queued.delta, next.delta].filter(Boolean);
    assert.deepEqual(State.restore(saved, deltas).snapshot(), s.snapshot());
  }
});

test("JR：撤销未被本轮跳过的 D，B 在撤销之后才调用 wait 也能重试", { timeout: 5000 }, async t => {
  const queue = createScheduler({ cpu: 1, gpu: 1 });
  const targets: Record<string, Quotas> = { A: { cpu: 1 }, D: { cpu: 1, gpu: 1 } };
  const entered = new Map(Object.keys(targets).map(id => [id, Promise.withResolvers<void>()]));
  const peer = Promise.withResolvers<Context>();
  const finish = Promise.withResolvers<void>();
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(input, ctx) {
      const id = String(input);
      if (id === "B") {
        peer.resolve(ctx);
        await finish.promise;
        return null;
      }
      await ctx.save(id);
      await Promise.race([ctx.requestUsage(targets[id], { id }), Promise.reject(new Error("断线"))]);
    },
    async resume(saved, ctx) {
      const id = String(saved);
      entered.get(id)!.resolve();
      await finish.promise;
      await assert.rejects(ctx.requestUsage(targets[id], { id }), { code: "cancelled" });
      return null;
    },
  } }]]), [], queue);
  const run = (id: string) => runtime.run([{ id, action: "work", input: id, sources: {} }], id, t.signal);
  const pending = [];
  try {
    queue.pauseLimit("cpu", true);
    for (const [id, ready] of entered) {
      await assert.rejects(run(id), /断线/);
      const resumed = run(id);
      pending.push(resumed);
      await Promise.race([ready.promise, resumed]);
    }
    queue.pauseLimit("cpu", false);
    pending.push(run("B"));
    const b = await peer.promise;
    assert.deepEqual(queue.admissionQueue().entries.map(row => [row.id, row.reasons.map(r => r.kind)]),
      [["A", ["delivery"]], ["D", ["quota", "delivery"]]]);
    assert(!b.setUsage({ gpu: 1 }).ok);
    assert.equal(queue.cancelUsage("D"), "cancelled");
    assert.equal(queue.usage().gpu, 0);
    await b.wait();
    assert(b.setUsage({ gpu: 1 }).ok);
    assert.equal(queue.usage().gpu, 1);
  } finally {
    for (const id of entered.keys()) queue.cancelUsage(id);
    finish.resolve();
    await Promise.all(pending);
    assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
  }
});

test("拒绝依据模型：少看申请、关联池或本池中的任何一类都会漏掉可重试的变化", () => {
  const s = new State({ limits: { cpu: 2, gpu: 1, disk: 1 } }, "host");
  start(s, "cache", { cpu: 1 });
  const a = start(s, "A"), b = start(s, "B");
  const target = { cpu: 1, gpu: 1 };
  s.queueUsage(a, target, "claim");
  assert.equal(s.admit(undefined, ["claim"]).delta, null);
  assert(!s.setUsage(b, { gpu: 1 }).result.ok);

  // 只有一份竞争申请，直接按输入给出证据和各次写入命中的键，不假设内核已返回这些键。
  const proof = new Set(["work:A", ...Object.keys(target).map(name => "pool:" + name)]);
  const cases: [string, (state: State) => void, boolean][] = [
    ["work:A", x => x.pauseUsage("claim"), true],
    ["work:A", x => x.control({ pause: ["A"] }), true],
    ["work:A", x => x.cancelUsage("claim"), true],
    ["pool:cpu", x => x.setLimit("cpu", 1), true],
    ["pool:gpu", x => x.setLimit("gpu", 2), true],
    ["pool:cpu", x => x.setLimit("cpu", 3), false],
    ["pool:disk", x => x.setLimit("disk", 2), false],
  ];
  for (const [key, edit, allowed] of cases) {
    const x = s.fork();
    edit(x);
    const retry = x.setUsage(x.ticket(b.id, b.run)!, { gpu: 1 });
    assert.equal(retry.result.ok, allowed);
    if (allowed) assert(proof.has(key));
    if (key === "pool:disk") assert(!proof.has(key));
  }
});

test("按每次提交重读一个受保护的池：无关变更多时要查多少次候选", () => {
  const samples = [];
  for (const n of [2, 4, 8, 16]) {
    const s = new State({ limits: { cpu: 1, gpu: n, disk: 1 } }, "host");
    const b = start(s, "B");
    const owners = Array.from({ length: n }, (_, i) => start(s, "A" + i));
    for (const a of owners) assert.equal(s.queueUsage(a, { cpu: 1, gpu: 1 }, a.id).result.status, "pending");
    assert.equal(s.admit(undefined, owners.map(a => a.id)).delta, null);
    function read() {
      const { result, delta } = s.setUsage(b, { gpu: 1 });
      assert(!result.ok && result.reasons[0].queued === n && !delta);
    }
    const before = s.admissionChecks;
    read();
    const first = s.admissionChecks - before;
    read();
    const cached = s.admissionChecks - before - first;
    const startChecks = s.admissionChecks;
    for (let i = 0; i < n; i++) {
      assert(s.setLimit("disk", 2 + i % 2).delta);
      read();
    }
    samples.push({ n, first, cached, afterDisk: s.admissionChecks - startChecks });
    s.pauseUsage(owners[0].id);
    assert(s.setUsage(b, { gpu: 1 }).result.ok);
  }
  console.table(samples);
});
