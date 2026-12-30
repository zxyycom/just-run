import assert from "node:assert/strict";
import { test } from "node:test";
import { createLifecycle } from "../../plugins/runtime/lifecycle.ts";

test("取消一个等待者不打断他人共用的初始化", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const ready = Promise.withResolvers<void>();
  const app = createLifecycle<{ feed: AbortSignal }>({
    feed: {
      async create({ signal }) {
        started.resolve(signal);
        await ready.promise;
        return signal;
      },
    },
  });
  const controller = new AbortController();
  const leaving = app.acquire("feed", { holder: "left", signal: controller.signal });
  const staying = app.acquire("feed", { holder: "right" });
  const shared = await started.promise;
  controller.abort();
  await assert.rejects(leaving, { name: "AbortError" });
  assert(!shared.aborted);
  ready.resolve();
  assert.equal((await staying).value, shared);
  await app.close();
});

test("部分启动失败只回滚本次孤立资源，保留在用依赖；显式重试后逆序收尾", async () => {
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
  await assert.rejects(app.acquire("view", { holder: "first" }), { binding: "stats", stage: "create" });
  assert.deepEqual(trace, ["+feed", "+cache", "+stats", "-stats", "-cache"]);
  trace.length = 0;
  fail = false;
  await app.acquire("view", { holder: "retry" });
  await app.close();
  assert.deepEqual(trace.slice(0, 5), ["+cache", "+stats", "+view", "-view", "-stats"]);
  assert.deepEqual(trace.slice(5).sort(), ["-cache", "-feed"]); // 两个同级依赖没有先后约束。
});

test("关闭抢先于就绪，晚到的实例只停止一次，停止失败仍清理", async () => {
  const started = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  const trace: string[] = [];
  const app = createLifecycle<{ late: number }>({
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
  const pending = app.acquire("late", { holder: "waiting" });
  await started.promise;
  const closing = app.close();
  await assert.rejects(pending, /已关闭/);
  await assert.rejects(app.acquire("late", { holder: "new" }), /已关闭/);
  ready.resolve();
  for (const done of [closing, app.close()]) await assert.rejects(done, { binding: "late", stage: "stop" });
  assert.deepEqual(trace, ["stop:7", "cleanup"]);
});

test("使用中取消与关闭共用一次退订，等待在途工作并报告异步清理错误", async () => {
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

test("最后一个等待者取消后，并发重试必须等上次退订且只启动一次", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const cleaning = Promise.withResolvers<void>();
  const drain = Promise.withResolvers<void>();
  let starts = 0;
  let released = false;
  const app = createLifecycle<{ feed: boolean }>({
    feed: {
      async create({ signal, defer }) {
        if (++starts > 1) return released;
        defer(async () => {
          cleaning.resolve();
          await drain.promise;
          released = true;
        });
        started.resolve();
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        return false;
      },
    },
  });
  const first = app.acquire("feed", { holder: "old", signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  await cleaning.promise;
  const retries = ["a", "b"].map(holder => app.acquire("feed", { holder }));
  drain.resolve();
  const leases = await Promise.all(retries);
  assert.deepEqual(leases.map(lease => lease.value), [true, true]);
  assert.equal(starts, 2);
  await app.close();
});

test("装配时拒绝依赖环和共享实例对使用期资源的越界持有", () => {
  assert.throws(() => createLifecycle({
    a: { dependsOn: ["b"], create() {} }, b: { dependsOn: ["a"], create() {} },
  }), /依赖环/);
  assert.throws(() => createLifecycle({
    a: { dependsOn: ["b"], create() {} }, b: { scope: "use", create() {} },
  }), /a.*使用期.*b/);
});
