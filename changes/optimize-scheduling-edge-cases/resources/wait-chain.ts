// 调查反例，按契约断言；基线偏差与复跑方式见同目录 findings.md。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Binding, Context, Quotas } from "../../../src/model.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { createScheduler } from "../../../src/scheduler.ts";
import { State } from "../../../vendor/scheduler-core/src/state.ts";

const limits = { cpu: 1, gpu: 2, io: 1, spare: 1 };

// A、B 登记时还有一份 GPU 可用。降额后两者的目标仍合法，但已互等。
function closedPair(c: Quotas, d?: Quotas) {
  const state = new State({ limits });
  const add = [{ id: "A", uses: { cpu: 1 } }, { id: "B", uses: { gpu: 1 } }, { id: "C", uses: c }];
  if (d) add.push({ id: "D", uses: d });
  state.edit({ add });
  const tickets = Object.fromEntries(add.map(({ id }) => {
    const ticket = state.select().result;
    assert(ticket && ticket.id === id);
    return [id, ticket] as const;
  }));
  assert.equal(state.queueUsage(tickets.A, { gpu: 1 }, "A").result.status, "pending");
  assert.equal(state.queueUsage(tickets.B, { cpu: 1 }, "B").result.status, "pending");
  assert.deepEqual(state.stalledUsages(), []);
  state.setLimit("gpu", 1);
  assert.deepEqual(reasons(state), { A: "deadlock", B: "deadlock" });
  return { state, tickets };
}

function reasons(state: State) {
  return Object.fromEntries(state.stalledUsages().map(row => [row.id, row.reason]));
}

test("三票：C 独占无人申请的 IO，不应从受牵连变成互等成员", () => {
  const variants: Quotas[] = [{}, { io: 1 }];
  for (const uses of variants) {
    const { state, tickets } = closedPair(uses);
    assert.equal(state.queueUsage(tickets.C, { cpu: 1 }, "C").result.status, "pending");
    const expected = { A: "deadlock", B: "deadlock", C: "blocked" };
    assert.deepEqual(reasons(state), expected);
    assert.deepEqual(reasons(State.restore(state.snapshot())), expected);
    assert(state.settle(tickets.C).result);
    assert.deepEqual(reasons(state), { A: "deadlock", B: "deadlock" });
  }
});

test("四票：D → C → A ↔ B，交换登记次序或给 D 一份闲置资源都不产生新环", () => {
  // 先跑原误拒轨迹，再分别交换登记顺序、移除 D 的占用。
  const orders = [["D", "C"], ["C", "D"]] as const;
  for (const spare of [true, false]) for (const [first, second] of orders) {
    const { state, tickets } = closedPair({ io: 1 }, spare ? { spare: 1 } : {});
    const request = (target: State, id: "C" | "D") => {
      const ticket = target.ticket(id, tickets[id].run);
      assert(ticket);
      const { result } = target.queueUsage(ticket, id === "C" ? { cpu: 1 } : { io: 1 }, id);
      assert.equal(result.status, "pending", JSON.stringify({ spare, first, second, id }));
    };
    request(state, first);
    const copy = State.restore(state.snapshot());
    for (const target of [state, copy]) {
      request(target, second);
      assert.deepEqual(reasons(target), { A: "deadlock", B: "deadlock", C: "blocked", D: "blocked" });
    }

    // A 先拿到 GPU，B 的 CPU 申请早于 C；只有 C 放回 IO，D 才能继续。
    state.setLimit("gpu", 2);
    for (const id of ["A", "B", "C", "D"]) {
      const next = state.admit().result;
      assert(next && "requestId" in next);
      assert.equal(next.requestId, id);
      assert.equal(next.id, id);
      assert.equal(next.run, tickets[id].run);
      assert(state.settle(tickets[id]).result);
    }
    assert.equal(state.admit().delta, null);
    assert.equal(state.usage().running, 0);
  }
});

test("真环对照：C 改为申请 D 手中的 spare，须拒绝新增的 C ↔ D", () => {
  const { state, tickets } = closedPair({ io: 1 }, { spare: 1 });
  assert.equal(state.queueUsage(tickets.D, { io: 1 }, "D").result.status, "pending");
  const before = state.snapshot();
  const rejected = state.queueUsage(tickets.C, { spare: 1 }, "C");
  assert.equal(rejected.result.status, "deadlock");
  assert.equal(rejected.delta, null);
  assert.deepEqual(state.snapshot(), before);
});

// 用实际动作入口观察拒绝码；先撤销再结算，让尚在等待和根本未受理可区分。
async function throughJR(spare: boolean) {
  const queue = createScheduler(limits);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const actors = new Map<string, Context>();
  const registry = new Map<string, Binding>();
  const initial: Record<string, Quotas> = { A: { cpu: 1 }, B: { gpu: 1 }, C: { io: 1 }, D: spare ? { spare: 1 } : {} };
  for (const [id, uses] of Object.entries(initial)) {
    registry.set(id, { version: "1", uses, plugin: { async default(_, ctx) {
      actors.set(id, ctx);
      if (actors.size === registry.size) started.resolve();
      await finish.promise;
      return null;
    } } });
  }
  const runtime = createRuntime(registry, [], queue);
  const tasks = [...registry.keys()].map(id => ({ id, action: id, input: null, sources: {} }));
  const deadline = AbortSignal.timeout(5000);
  const stopActors = () => finish.resolve();
  deadline.addEventListener("abort", stopActors, { once: true });
  const running = runtime.run(tasks, "chain", deadline).finally(runtime.drain);
  function actor(id: string) {
    const ctx = actors.get(id);
    assert(ctx, id);
    return ctx;
  }
  const ask = (id: string, target: Quotas) => actor(id).requestUsage(target, { id })
    .then(() => "granted", (error: unknown) => {
      if (error instanceof Error && "code" in error) return error.code;
      throw error;
    });
  try {
    await Promise.race([started.promise, running]);
    deadline.throwIfAborted();
    const release = queue.holdDispatch();
    try {
      const a = ask("A", { gpu: 1 }), b = ask("B", { cpu: 1 });
      queue.setLimit("gpu", 1);
      const d = ask("D", { io: 1 }), c = ask("C", { cpu: 1 });
      const receipt = actor("C").cancelUsage("C");
      for (const id of ["A", "B", "D"]) actor(id).cancelUsage(id);
      const [code, ...others] = await Promise.all([c, a, b, d]);
      assert.deepEqual(others, ["cancelled", "cancelled", "cancelled"]);
      return { receipt, code };
    } finally {
      release();
    }
  } finally {
    deadline.removeEventListener("abort", stopActors);
    stopActors();
    await running;
    assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0, io: 0, spare: 0 });
  }
}

test("JR 动作：D 持有 spare 与否，C 都应能排队并由原票撤销", async () => {
  const expected = { receipt: "cancelled", code: "cancelled" };
  assert.deepEqual(await throughJR(false), expected);
  assert.deepEqual(await throughJR(true), expected);
});
