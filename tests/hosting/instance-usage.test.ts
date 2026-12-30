import assert from "node:assert/strict";
import { test } from "node:test";
import { createLifecycle } from "../../plugins/runtime/lifecycle.ts";
import { createResources, createRuntime } from "../../plugins/runtime/runtime.ts";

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

test("共享实例在初始化前占 8 份，动作只增 2 份，闲置后保留实例票", bounded, async () => {
  const resources = createResources({ memory: 10 });
  const app = createLifecycle({
    model: {
      uses: { memory: 8 },
      create() { return { initial: resources.usage().memory }; },
      stop() {},
    },
  }, { resources });
  const [a, b] = await Promise.all([app.acquire("model", view), app.acquire("model", { holder: "other" })]);
  assert.equal(a.value.initial, 8);
  assert.equal(a.value, b.value);
  const { ticket } = app.inspect()[0].instances[0];
  assert(ticket);
  assert.equal(app.confirmReleased(ticket), false);
  let disconnected = 0;
  const borrower = createLifecycle({
    model: { borrow: a.value, disconnect() { disconnected++; } },
  }, { resources });
  assert.equal((await borrower.acquire("model", view)).value, a.value);
  await borrower.close();
  assert.equal(disconnected, 1);
  await a.release();
  const jr = createRuntime({ resources, plugins: {
    infer: {
      uses: { memory: 2 },
      default(_, ctx) {
        return { used: resources.usage().memory, extra: ctx.setUsage({ memory: 3 }).ok };
      },
    },
  } });
  assert.deepEqual(await jr.call("infer", null), { used: 10, extra: false });
  assert.equal(resources.usage().memory, 8);
  await jr.close();
  await b.release();
  resources.setLimit("memory", 0);
  assert.equal(resources.usage().memory, 8);
  await app.close();
  assert.equal(resources.usage().memory, 0);
});

test("使用期实例须等到真正释放才可复用额度；撤销排队不影响其他人", bounded, async () => {
  const resources = createResources({ gpu: 1 });
  const stopping = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>();
  let starts = 0;
  const app = createLifecycle({
    model: {
      scope: "use", uses: { gpu: 1 }, create: () => ++starts,
      async stop() { stopping.resolve(); await stopped.promise; },
    },
  }, { resources });
  const a = await app.acquire("model", view);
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

test("最后一位取消传至正在启动的依赖，部分初始化清理完成才归还", bounded, async () => {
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
    view: { dependsOn: ["model"], create() {} },
  }, { resources });
  const controller = new AbortController();
  const pending = app.acquire("view", { ...view, signal: controller.signal });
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
  const app = createLifecycle({ model }, { resources });
  await assert.rejects(app.acquire("model", view), error => {
    assert(error instanceof Error && "stage" in error && error.stage === "admission");
    assert(error.cause instanceof Error && "code" in error.cause && error.cause.code === "exceeded");
    return true;
  });
  assert.equal(starts, 0);
  await app.close();
});
