// 调查反例，按契约断言。当前实现的偏差应使进程非零退出，见同目录 findings.md。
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
  const tickets = add.map(({ id }) => {
    const ticket = state.select().result;
    assert(ticket && ticket.id === id);
    return ticket;
  });
  assert.equal(state.queueUsage(tickets[0], { gpu: 1 }, "A").result.status, "pending");
  assert.equal(state.queueUsage(tickets[1], { cpu: 1 }, "B").result.status, "pending");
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
  const observed = variants.map(uses => {
    const { state, tickets } = closedPair(uses);
    assert.equal(state.queueUsage(tickets[2], { cpu: 1 }, "C").result.status, "pending");
    const before = reasons(state);
    assert.deepEqual(reasons(State.restore(state.snapshot())), before);
    state.settle(tickets[2]);
    assert.deepEqual(reasons(state), { A: "deadlock", B: "deadlock" });
    return before.C;
  });
  assert.deepEqual(observed, ["blocked", "blocked"]);
});

test("四票：D → C → A ↔ B，交换登记次序或给 D 一份闲置资源都不产生新环", () => {
  const observations = [];
  for (const spare of [false, true]) for (const order of ["CD", "DC"]) {
    const { state, tickets } = closedPair({ io: 1 }, spare ? { spare: 1 } : {});
    const request = (s: State, id: string) => {
      const ticket = s.ticket(id, tickets[id === "C" ? 2 : 3].run);
      assert(ticket);
      return s.queueUsage(ticket, id === "C" ? { cpu: 1 } : { io: 1 }, id);
    };
    assert.equal(request(state, order[0]).result.status, "pending");
    const snapshot = state.snapshot();
    const copy = State.restore(snapshot);
    const { result, delta } = request(state, order[1]);
    assert.deepEqual(request(copy, order[1]).result, result);
    if (!delta) assert.deepEqual(state.snapshot(), snapshot);
    observations.push({ spare, order, status: result.status });
    // 放回一份 GPU。拒绝不代表归还；若 C 未登记，需另行结算 C，D 才能继续。
    state.setLimit("gpu", 2);
    const granted = [];
    for (let i = 0; i < tickets.length; i++) {
      const next = state.admit().result;
      if (!next) break;
      granted.push(next.id);
      const ticket = tickets.find(t => t.id === next.id);
      assert(ticket);
      state.settle(ticket);
    }
    if (!delta) {
      assert.deepEqual(granted, ["A", "B"]);
      assert.equal(state.usage().quotas.io.used, 1);
      state.settle(tickets[2]);
      assert.equal(state.admit().result?.id, "D");
      state.settle(tickets[3]);
    } else assert.deepEqual(granted, ["A", "B", "C", "D"]);
    assert.equal(state.usage().running, 0);
  }
  assert.deepEqual(observations.filter(row => row.status !== "pending"), []);
});

test("真环对照：C 改为申请 D 手中的 spare，须拒绝新增的 C ↔ D", () => {
  const { state, tickets } = closedPair({ io: 1 }, { spare: 1 });
  assert.equal(state.queueUsage(tickets[3], { io: 1 }, "D").result.status, "pending");
  const before = state.snapshot();
  assert.equal(state.queueUsage(tickets[2], { spare: 1 }, "C").result.status, "deadlock");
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
  const running = runtime.run(tasks, "chain", AbortSignal.timeout(5000));
  const ask = (id: string, target: Quotas) => actors.get(id)!.requestUsage(target, { id })
    .then(() => "granted", (error: unknown) => {
      if (error instanceof Error && "code" in error) return error.code;
      throw error;
    });
  try {
    await Promise.race([started.promise, running]);
    const release = queue.holdDispatch();
    try {
      const a = ask("A", { gpu: 1 }), b = ask("B", { cpu: 1 });
      queue.setLimit("gpu", 1);
      const d = ask("D", { io: 1 }), c = ask("C", { cpu: 1 });
      const receipt = actors.get("C")!.cancelUsage("C");
      for (const id of ["A", "B", "D"]) actors.get(id)!.cancelUsage(id);
      assert.deepEqual(await Promise.all([a, b, d]), ["cancelled", "cancelled", "cancelled"]);
      return { receipt, code: await c };
    } finally {
      release();
    }
  } finally {
    finish.resolve();
    await running;
    await runtime.drain();
    assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0, io: 0, spare: 0 });
  }
}

test("JR 动作：D 持有 spare 与否，C 都应能排队并由原票撤销", async () => {
  const expected = { receipt: "cancelled", code: "cancelled" };
  assert.deepEqual(await throughJR(false), expected);
  assert.deepEqual(await throughJR(true), expected);
});
