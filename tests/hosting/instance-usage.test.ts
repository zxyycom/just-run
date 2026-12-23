import assert from "node:assert/strict";
import { test } from "node:test";
import { createLifecycle } from "../../packages/runtime/lifecycle.ts";
import { createResources, createRuntime } from "../../packages/runtime/runtime.ts";

const view = { holder: "view" };
const bounded = { timeout: 3000 };

for (const dependsOn of [[], ["cache"]] as const) {
  test("共池关闭只撤销本方排队，等在途业务完成：" + (dependsOn.length ? "显式依赖" : "仅共享额度"),
    bounded, async () => {
      const resources = createResources({ gpu: 1, cpu: 1 });
      const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
      let ran = 0, released = false;
      const app = createLifecycle({
        cache: { uses: { gpu: 1 }, create() {}, stop() { released = true; } },
        jr: {
          dependsOn,
          create: () => createRuntime({ resources, plugins: {
            queued: { uses: { gpu: 1 }, default: () => ++ran },
            active: {
              uses: { cpu: 1 },
              async default(_, ctx) { started.resolve(); await finish.promise; return ctx.signal.aborted; },
            },
          } }),
          stop: jr => jr.close(),
        },
      }, { resources });
      await app.acquire("cache", view);
      const { value: jr } = await app.acquire("jr", view);
      const other = createRuntime({ resources, plugins: { queued: { uses: { gpu: 1 }, default: () => 7 } } });
      const pending = assert.rejects(jr.call("queued", null), { status: "cancelled" });
      const external = other.call("queued", null);
      const active = jr.call("active", null);
      await started.promise;
      const closing = app.close();
      await pending;
      assert.equal(resources.usage().cpu, 1);
      if (dependsOn.length) {
        assert.equal(released, false);
        assert.equal(resources.usage().gpu, 1);
      } else {
        assert.equal(await external, 7, "独立实例应先行归还，不能等在途动作退出");
      }
      finish.resolve();
      assert.equal(await active, false);
      await closing;
      if (dependsOn.length) assert.equal(await external, 7);
      assert(released);
      assert.equal(ran, 0);
      assert.deepEqual(resources.usage(), { gpu: 0, cpu: 0 });
      await other.close();
    });
}

test("关闭空闲依赖图时，兄弟节点独立收尾，共同依赖最后停止一次", bounded, async () => {
  const trace: string[] = [];
  const cacheStarted = Promise.withResolvers<void>(), peerStarted = Promise.withResolvers<void>();
  const app = createLifecycle({
    source: { create() {}, stop() { trace.push("source"); } },
    cache: {
      dependsOn: ["source"], create() {},
      async stop() { cacheStarted.resolve(); await peerStarted.promise; trace.push("cache"); },
    },
    peer: {
      dependsOn: ["source"], create() {},
      async stop() { peerStarted.resolve(); await cacheStarted.promise; trace.push("peer"); },
    },
    view: { dependsOn: ["cache", "peer"], create() {}, stop() { trace.push("view"); } },
  });
  const lease = await app.acquire("view", view);
  await lease.release();
  await app.close();
  assert.equal(trace[0], "view");
  assert.deepEqual(trace.slice(1, -1).sort(), ["cache", "peer"]);
  assert.equal(trace.at(-1), "source");
});

test("共享实例在初始化前占 8 份；两次推理各增 2 份，空闲仍持有原票", bounded, async () => {
  const resources = createResources({ memory: 12 });
  const uses = { memory: 8 };
  const started = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  let starts = 0;
  const app = createLifecycle({
    model: {
      uses,
      async create() { starts++; started.resolve(); await ready.promise; return {}; },
      stop() {},
    },
  }, { resources });
  uses.memory = 1;
  const left = app.acquire("model", view), right = app.acquire("model", { holder: "other" });
  await started.promise;
  assert.equal(resources.usage().memory, 8);
  ready.resolve();
  const [a, b] = await Promise.all([left, right]);
  assert.equal(starts, 1);
  assert.equal(a.value, b.value);
  const { ticket } = app.inspect()[0].instances[0];
  assert(ticket);
  assert.equal(app.confirmReleased(ticket), false);
  const borrower = createLifecycle({ model: { borrow: a.value } }, { resources });
  await borrower.acquire("model", view);
  await borrower.close();
  await a.release();
  const calls = [0, 1].map(() => ({ begin: Promise.withResolvers<void>(), done: Promise.withResolvers<number>() }));
  const jr = createRuntime({ resources, plugins: {
    infer: {
      uses: { memory: 2 },
      default(index: number) { calls[index].begin.resolve(); return calls[index].done.promise; },
    },
    spare: (_, ctx) => ctx.setUsage({ memory: 1 }).ok,
  } });
  const results = calls.map((_, index) => jr.call("infer", index));
  await Promise.all(calls.map(call => call.begin.promise));
  assert.equal(resources.usage().memory, 12);
  assert.equal(await jr.call("spare", null), false);
  for (const [i, call] of calls.entries()) {
    call.done.resolve(i);
    assert.equal(await results[i], i);
    assert.equal(resources.usage().memory, [10, 8][i]);
  }
  await jr.close();
  await b.release();
  resources.setLimit("memory", 0);
  assert.equal(resources.usage().memory, 8);
  await app.close();
  assert.equal(resources.usage().memory, 0);
});

test("独立池同名互不占用；同池的使用期实例须等到真正释放，排队可撤销", bounded, async () => {
  const resources = createResources({ gpu: 1 });
  const other = createResources({ gpu: 1 });
  const stopping = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>();
  let starts = 0;
  const app = createLifecycle({
    model: {
      scope: "use", uses: { gpu: 1 }, create: () => ++starts,
      async stop() { stopping.resolve(); await stopped.promise; },
    },
  }, { resources });
  const a = await app.acquire("model", view);
  assert.equal(other.available().gpu, 1);
  const controller = new AbortController();
  const cancelled = app.acquire("model", { ...view, signal: controller.signal });
  const pending = app.acquire("model", view);
  const closing = a.release();
  await stopping.promise;
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(starts, 1);
  assert.equal(resources.usage().gpu, 1);
  stopped.resolve();
  await closing;
  assert.equal((await pending).value, 2);
  await app.close();
  assert.equal(starts, 2);
  assert.equal(resources.usage().gpu, 0);
});

test("依赖部分启动失败：按各自回滚结果归还，未启动的父项不占用", bounded, async () => {
  const resources = createResources({ memory: 8 });
  let peak = 0;
  const app = createLifecycle({
    cache: { uses: { memory: 2 }, create() {}, stop() {} },
    model: {
      dependsOn: ["cache"], uses: { memory: 3 },
      create({ defer }) {
        peak = resources.usage().memory;
        defer(() => { throw new Error("部分清理失败"); });
        throw new Error("未就绪");
      },
    },
    view: { dependsOn: ["model"], uses: { memory: 1 }, create() {}, stop() {} },
  }, { resources });
  await assert.rejects(app.acquire("view", view), error => {
    assert(error instanceof AggregateError);
    assert.deepEqual(error.errors.map(e => [e.binding, e.stage]).sort(), [["model", "cleanup"], ["model", "create"]]);
    return true;
  });
  assert.equal(peak, 5);
  assert.equal(resources.usage().memory, 3, "启动失败须立即回滚无人使用的依赖，不能靠关闭环境归还");
  await app.close();
  assert.equal(resources.usage().memory, 3);
  const [row] = app.inspect().flatMap(b => b.instances);
  assert.equal(row.state, "unconfirmed");
  assert.equal(row.stage, "cleanup");
  assert(row.ticket && app.confirmReleased(row.ticket));
  assert.equal(app.confirmReleased(row.ticket), false);
  assert.equal(resources.usage().memory, 0);
});

test("最后一位取消后，部分初始化清理完成才归还", bounded, async () => {
  const resources = createResources({ gpu: 1 });
  const entered = Promise.withResolvers<void>(), cleaning = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  const app = createLifecycle({
    model: {
      uses: { gpu: 1 },
      async create({ signal, defer }) {
        defer(() => { cleaning.resolve(); return cleaned.promise; });
        entered.resolve();
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        signal.throwIfAborted();
      },
    },
  }, { resources });
  const controller = new AbortController();
  const pending = app.acquire("model", { ...view, signal: controller.signal });
  await entered.promise;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await cleaning.promise;
  assert.equal(resources.usage().gpu, 1);
  cleaned.resolve();
  await app.close();
  assert.equal(resources.usage().gpu, 0);
});

test("启动、使用方退订、卸载未确认时保留各自的票，核实后才允许重新分配", bounded, async () => {
  const resources = createResources({ gpu: 4 });
  const uses = { gpu: 1 };
  const app = createLifecycle({
    partial: { uses, create() { throw new Error("没有释放回执"); } },
    failed: { uses, create() {}, stop() { throw new Error("卸载失败"); } },
    lost: { uses, create() {}, stop() { return "unconfirmed"; } },
    held: { uses, create() {}, stop() {} },
  }, { resources });
  await assert.rejects(app.acquire("partial", view), { stage: "create" });
  await app.acquire("failed", view);
  await app.acquire("lost", view);
  const held = await app.acquire("held", view);
  held.defer(() => "unconfirmed");
  await assert.rejects(app.close(), AggregateError);
  const bindings = app.inspect();
  assert.deepEqual(Object.fromEntries(bindings.map(({ name, instances }) => [name, instances.map(r => r.stage)])),
    { partial: ["create"], failed: ["stop"], lost: ["stop"], held: ["release"] });
  const jr = createRuntime({ resources, plugins: { canRun: (_, ctx) => ctx.setUsage(uses).ok } });
  assert.equal(await jr.call("canRun", null), false);
  const unrelated = createLifecycle({}, { resources });
  const rows = bindings.flatMap(b => b.instances);
  for (const [i, { ticket, state }] of rows.entries()) {
    assert(ticket && state === "unconfirmed");
    assert.equal(unrelated.confirmReleased(ticket), false);
    assert.equal(app.confirmReleased(ticket), true);
    assert.equal(resources.usage().gpu, rows.length - i - 1);
    if (!i) assert.equal(await jr.call("canRun", null), true);
  }
  await jr.close();
  await unrelated.close();
  assert.equal(resources.usage().gpu, 0);
  assert.deepEqual(app.inspect().flatMap(b => b.instances), []);
});

test("错误装配或超限不能绕开调度启动", bounded, async () => {
  const resources = createResources({ gpu: 0 });
  let starts = 0;
  const model = { uses: { gpu: 1 }, create: () => ++starts };
  assert.throws(() => createLifecycle({ model }), /resources/);
  assert.throws(() => createLifecycle({ model }, { resources: createResources({}) }), /gpu/);
  // @ts-expect-error JS 调用也要拒绝双重容量来源。
  assert.throws(() => createRuntime({ plugins: { count: () => 0 }, resources, limits: {} }), /resources.*limits/);
  // @ts-expect-error JS 消费方也不能给借用对象重复记账。
  assert.throws(() => createLifecycle({ model: { borrow: {}, uses: model.uses } }, { resources }), /借用/);
  const app = createLifecycle({ model }, { resources });
  await assert.rejects(app.acquire("model", view), error => {
    assert(error instanceof Error && "stage" in error && error.stage === "admission");
    assert(error.cause instanceof Error && "code" in error.cause && error.cause.code === "exceeded");
    return true;
  });
  assert.equal(starts, 0);
  await app.close();
});
