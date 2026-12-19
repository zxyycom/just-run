// node workflows/lifecycle.ts
import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { test } from "node:test";
import { createLifecycle } from "../packages/runtime/lifecycle.ts";
import { createRuntime, type Action, type Runtime } from "../packages/runtime/runtime.ts";

await test("纯事件源只启动一次；取消等待和关闭一个视图均不影响另一视图", async () => {
  const started = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  let starts = 0, delivered = 0, stops = 0, listeners = -1;
  const app = createLifecycle({
    feed: {
      async create() { starts++; started.resolve(); await ready.promise; return new EventEmitter(); },
      stop(feed) { stops++; listeners = feed.listenerCount("tick"); },
    },
  });
  assert.deepEqual(app.inspect().map(b => b.name), ["feed"]);
  assert.equal(starts, 0);
  const controller = new AbortController();
  const { signal } = controller;
  const cancelled = app.acquire("feed", { holder: "closed", signal });
  const open = (holder: string) => app.acquire("feed", { holder }).then(lease => { delivered++; return lease; });
  const left = open("left"), right = open("right");
  await started.promise;
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(getEventListeners(signal, "abort").length, 0);
  assert.equal(delivered, 0);
  ready.resolve();
  const [a, b] = await Promise.all([left, right]);
  assert.equal(starts, 1);
  assert.equal(a.value, b.value);
  const seen: number[] = [];
  for (const [i, view] of [a, b].entries()) {
    const tick = () => seen.push(i);
    view.value.on("tick", tick);
    view.defer(() => { view.value.off("tick", tick); });
  }
  b.value.emit("tick");
  await Promise.all([a.release(), a.release()]);
  assert.deepEqual(app.inspect()[0].instances[0].holders, ["right"]);
  b.value.emit("tick");
  assert.deepEqual(seen, [0, 1, 1]);
  await Promise.all([app.close(), app.close()]);
  assert.deepEqual([listeners, stops], [0, 1]);
});

await test("普通函数、动作插件与嵌入环境直接组合；使用期各自关闭，外部环境只断开", async () => {
  const count = (text: string) => text.length;
  const external = createRuntime({ plugins: { count } });
  let disconnected = 0;
  const app = createLifecycle<{ plugin: Action; local: Runtime; external: Runtime }>({
    plugin: { create: () => ({ default: count }) },
    local: {
      scope: "use", dependsOn: ["plugin"],
      create({ get }) { return createRuntime({ plugins: { count: get("plugin") } }); },
      stop(jr) { return jr.close(); },
    },
    external: { borrow: external, disconnect() { disconnected++; } },
  });
  const view = { holder: "view" };
  const first = await app.acquire("local", view), second = await app.acquire("local", view);
  const borrowed = await app.acquire("external", view);
  const state = Object.fromEntries(app.inspect().map(b => [b.name, b]));
  assert.deepEqual([state.plugin.instances[0].holders.length, state.local.instances.length, state.external.ownership],
    [2, 2, "borrowed"]);
  for (const jr of [first.value, second.value, borrowed.value]) assert.equal(await jr.call("count", "hello"), 5);
  await first.release();
  await assert.rejects(first.value.call("count", ""), /已关闭/);
  assert.equal(await second.value.call("count", "x"), 1);
  await app.close();
  await assert.rejects(second.value.call("count", ""), /已关闭/);
  assert.equal(disconnected, 1);
  assert.equal(await external.call("count", "ok"), 2);
  await external.close();
});

await test("显式绑定和环境隔离；同一绑定闲置后仍可复用，切版不改旧装配", async () => {
  const source = (config: number) => ({ create: () => ({ config }) });
  const bindings = { a: source(1), b: source(2) };
  const old = createLifecycle(bindings), other = createLifecycle(bindings);
  bindings.a = source(3);
  const next = createLifecycle(bindings);
  const view = { holder: "view" };
  const a = await old.acquire("a", view);
  await a.release();
  assert.equal(old.inspect().find(b => b.name === "a")?.instances[0].retained, true);
  const again = await old.acquire("a", view);
  assert.equal(again.value, a.value);
  assert.notEqual((await other.acquire("a", view)).value, again.value);
  const b = await old.acquire("b", view), changed = await next.acquire("a", view);
  assert.deepEqual([again.value.config, b.value.config, changed.value.config], [1, 2, 3]);
  await Promise.all([old.close(), other.close(), next.close()]);
});

await test("部分启动失败只回滚本次孤立资源，保留在用依赖；显式重试后逆序收尾", async () => {
  const trace: string[] = [];
  let fail = true;
  function record(name: string) {
    return { create() { trace.push("+" + name); }, stop() { trace.push("-" + name); } };
  }
  const app = createLifecycle({
    feed: record("feed"), cache: record("cache"),
    stats: {
      dependsOn: ["feed", "cache"],
      create({ defer }) {
        trace.push("+stats");
        defer(() => { trace.push("-stats"); });
        if (fail) throw new Error("not ready");
      },
    },
    view: { dependsOn: ["stats"], ...record("view") },
  });
  await app.acquire("feed", { holder: "other" });
  await Promise.all(["first", "second"].map(async holder => {
    await assert.rejects(app.acquire("view", { holder }), { binding: "stats", stage: "create" });
    assert.deepEqual(trace, ["+feed", "+cache", "+stats", "-stats", "-cache"]);
  }));
  trace.length = 0;
  fail = false;
  await app.acquire("view", { holder: "retry" });
  await app.close();
  assert.deepEqual(trace.slice(0, 5), ["+cache", "+stats", "+view", "-view", "-stats"]);
  assert.deepEqual(trace.slice(5).sort(), ["-cache", "-feed"]); // 两个同级依赖没有先后约束。
});

await test("关闭抢先于就绪；晚到的实例必须释放，单个停止失败也不阻断后续清理", async () => {
  const started = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  const trace: string[] = [];
  let otherStops = 0;
  const app = createLifecycle({
    other: { create() {}, stop() { otherStops++; } },
    late: {
      async create({ defer }) {
        defer(() => { trace.push("cleanup"); });
        started.resolve();
        await ready.promise;
        return 7;
      },
      stop(n) { trace.push("stop:" + n); throw new Error("failed"); },
    },
  });
  await app.acquire("other", { holder: "open" });
  const pending = app.acquire("late", { holder: "waiting" });
  await started.promise;
  const closing = app.close();
  await assert.rejects(pending, /已关闭/);
  await assert.rejects(app.acquire("other", { holder: "new" }), /已关闭/);
  ready.resolve();
  for (const done of [closing, app.close()]) await assert.rejects(done, { binding: "late", stage: "stop" });
  assert.deepEqual(trace, ["stop:7", "cleanup"]);
  assert.equal(otherStops, 1);
  assert.deepEqual(app.inspect().flatMap(b => b.instances), []);
});

await test("最后一个等待者取消能传至正在启动的依赖，撤销部分订阅", async () => {
  const started = Promise.withResolvers<void>(), cleaned = Promise.withResolvers<void>();
  const emitter = new EventEmitter();
  const app = createLifecycle({
    feed: {
      async create({ signal, defer }) {
        const listener = () => {};
        emitter.on("tick", listener);
        defer(() => { emitter.off("tick", listener); cleaned.resolve(); });
        started.resolve();
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      },
    },
    view: { dependsOn: ["feed"], create() {} },
  });
  const controller = new AbortController();
  const pending = app.acquire("view", { holder: "last", signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await cleaned.promise; // 不能靠关闭整个环境来代替取消传播。
  assert.equal(emitter.listenerCount("tick"), 0);
  await app.close();
});

await test("使用中取消与关闭共用一次退订，等待在途工作并报告异步清理错误", async () => {
  const drain = Promise.withResolvers<void>();
  const trace: string[] = [];
  const app = createLifecycle({
    feed: { create() {}, stop() { trace.push("stop"); } },
  });
  const controller = new AbortController();
  const lease = await app.acquire("feed", { holder: "view", signal: controller.signal });
  lease.defer(async () => {
    trace.push("unsubscribe");
    await drain.promise;
    trace.push("drained");
    throw new Error("failed");
  });
  controller.abort();
  const closing = app.close();
  drain.resolve();
  await assert.rejects(closing, { binding: "feed", stage: "release" });
  assert.deepEqual(trace, ["unsubscribe", "drained", "stop"]);
});

for (const reason of ["取消", "失败"]) {
  await test("首次启动" + reason + "后重试必须等旧监听退订，多个重试仍共用一次启动", async () => {
    const emitter = new EventEmitter(), controller = new AbortController();
    const started = Promise.withResolvers<void>(), cleaning = Promise.withResolvers<void>();
    const drain = Promise.withResolvers<void>();
    const seen: number[] = [];
    let starts = 0;
    const app = createLifecycle<{ feed: void }>({
      feed: {
        async create({ signal, defer }) {
          const id = ++starts, listen = () => seen.push(id);
          emitter.on("tick", listen);
          defer(async () => {
            cleaning.resolve();
            await drain.promise;
            emitter.off("tick", listen);
          });
          if (id !== 1) {
            emitter.emit("tick");
            return;
          }
          started.resolve();
          if (reason === "失败") throw new Error("failed");
          await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        },
      },
    });
    const first = assert.rejects(app.acquire("feed", { holder: "old", signal: controller.signal }),
      reason === "取消" ? { name: "AbortError" } : { stage: "create" });
    await started.promise;
    if (reason === "取消") controller.abort();
    await cleaning.promise;
    const retries = ["a", "b"].map(holder => app.acquire("feed", { holder }));
    drain.resolve();
    await Promise.all([first, ...retries]);
    await app.close();
    assert.deepEqual(seen, [2]);
    assert.equal(emitter.listenerCount("tick"), 0);
  });
}

for (const exit of ["正常等待", "取消", "关闭"]) {
  await test("同步回滚失败后" + exit + "仍能收到创建和退订两项错误", async () => {
    const cleaned = Promise.withResolvers<void>(), controller = new AbortController();
    const app = createLifecycle<{ feed: void }>({
      feed: {
        create({ defer }) {
          defer(() => { cleaned.resolve(); throw new Error("unsubscribe"); });
          throw new Error("create");
        },
      },
    });
    const both = (error: unknown) => {
      assert(error instanceof AggregateError);
      assert.deepEqual(error.errors.map(e => e.stage), ["create", "cleanup"]);
      return true;
    };
    const pending = app.acquire("feed", { holder: "view", signal: controller.signal });
    await cleaned.promise;
    if (exit === "正常等待") {
      await assert.rejects(pending, both);
      await app.close();
    } else {
      if (exit === "取消") controller.abort();
      const closing = app.close();
      await assert.rejects(pending, exit === "取消" ? { name: "AbortError" } : /已关闭/);
      await assert.rejects(closing, both);
    }
  });
}

await test("装配时拒绝依赖环和共享实例对使用期资源的越界持有", () => {
  assert.throws(() => createLifecycle({
    a: { dependsOn: ["b"], create() {} }, b: { dependsOn: ["a"], create() {} },
  }), /a -> b -> a/);
  assert.throws(() => createLifecycle({
    a: { dependsOn: ["b"], create() {} }, b: { scope: "use", create() {} },
  }), /a.*使用期.*b/);
});
