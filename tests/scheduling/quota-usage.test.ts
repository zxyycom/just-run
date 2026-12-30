import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Binding, Context, Json, Task } from "../../plugins/contracts/model.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { createScheduler } from "../../plugins/execution/scheduling/scheduler.ts";

function job(id: string, action = "work"): Task {
  return { id, action, input: id, sources: {} };
}

test("获配后、进入动作前取消，旧回执不能删除同键重试", { timeout: 5000 }, async t => {
  // 留足两份，重复派发会真的进入动作，而不是被额度不足挡住。
  const queue = createScheduler({ gpu: 2 });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let starts = 0;
  const runtime = createRuntime(new Map([["work", { version: "1", uses: { gpu: 1 }, plugin: {
    key: () => 1,
    async default() {
      const n = ++starts;
      entered.resolve();
      await release.promise;
      return n;
    },
  } }]]), [], queue);
  const stop = new AbortController();
  const call = (signal = new AbortController().signal) => runtime.call("work", null, signal);
  const retry = Promise.withResolvers<unknown>();
  const unsubscribe = queue.subscribe(({ kind }) => {
    if (kind !== "running") return;
    unsubscribe();
    stop.abort();
    retry.resolve(call());
  });
  try {
    await assert.rejects(call(stop.signal), { name: "AbortError" });
    await Promise.race([entered.promise, retry.promise]);
    const peer = runtime.run([{ ...job("peer"), input: null }], "peer", t.signal);
    while (runtime.status("peer", "peer") !== "running") await setImmediate(undefined, { signal: t.signal });
    assert.equal(queue.usage().gpu, 1);
    release.resolve();
    const [again, rows] = await Promise.all([retry.promise, peer]);
    assert.equal(again, 1);
    assert.equal(rows[0].result, 1);
  } finally {
    unsubscribe();
    release.resolve();
    await runtime.drain();
  }
  assert.equal(queue.usage().gpu, 0);
});

test("降额不阻断原单同键接续或结果复用，只拒绝真正的新票", async () => {
  const queue = createScheduler({ gpu: 1 });
  const sent: unknown[] = [];
  const runtime = createRuntime(new Map([["work", { version: "1", uses: { gpu: 1 }, plugin: {
    key: input => input,
    async default(input, ctx) {
      sent.push(input);
      await ctx.save(7);
      throw new Error("断线");
    },
    resume(value) { assert.equal(queue.usage().gpu, 1); return value; },
  } }]]), [], queue);
  const call = (key: string) => runtime.call("work", key, new AbortController().signal);
  await assert.rejects(call("old"), /核对/);
  queue.setLimit("gpu", 0);
  await assert.rejects(call("new"), { code: "exceeded" });
  assert.equal(await call("old"), 7);
  assert.equal(queue.usage().gpu, 0);
  assert.equal(await call("old"), 7);
  assert.deepEqual(sent, ["old"]);
});

test("获配保存失败时，同号重入也不能先交付成功", async () => {
  const queue = createScheduler({ gpu: 1 });
  const saving = Promise.withResolvers<void>();
  const fail = Promise.withResolvers<void>();
  const context = Promise.withResolvers<Context>();
  const request = (ctx: Context) => ctx.requestUsage({ gpu: 1 }, { id: "commit" });
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(_, ctx) { context.resolve(ctx); await request(ctx); return 1; },
  } }]]), [], queue, async () => {
    if (queue.usage().gpu) { saving.resolve(); await fail.promise; throw new Error("保存失败"); }
  });
  const failed = assert.rejects(runtime.run([job("commit")], "A"), /保存失败/);
  await saving.promise;
  const replay = assert.rejects(request(await context.promise), /申请编号|保存失败/);
  fail.resolve();
  await Promise.all([failed, replay]);
  assert.equal(queue.usage().gpu, 1, "保存失败保留已获配票据供恢复");
});

test("登记保存未确认时撤销，动作必须看到写入失败而非撤销回执", async () => {
  const queue = createScheduler({ gpu: 1 });
  queue.pauseLimit("gpu", true);
  const saving = Promise.withResolvers<void>();
  const write = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<void>();
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(_, ctx) {
      receipt.resolve(ctx.requestUsage({ gpu: 1 }, { id: "withdraw" }));
      await receipt.promise;
      return null;
    },
  } }]]), [], queue, async () => {
    if (queue.usageRequests()[0]?.status === "paused") {
      saving.resolve();
      await write.promise;
    }
  });
  const failed = assert.rejects(runtime.run([job("work")], "A"), /保存失败/);
  await saving.promise;
  assert.equal(queue.cancelUsage("withdraw"), "cancelled");
  await setImmediate(); // 给错误的提前交付留出一轮，登记写入仍未决。
  write.reject(new Error("登记写入失败"));
  // 只看 run 不够：运行时停发也可能掩盖动作已收到的撤销。
  await Promise.all([failed, assert.rejects(receipt.promise, /保存失败/)]);
});

test("已存进度的动作异常退出，同进程按原号接回，旧信号不能撤销新等待", async () => {
  const queue = createScheduler({ cpu: 1, gpu: 1 });
  queue.pauseLimit("gpu", true);
  const stale = new AbortController();
  const previous = Promise.withResolvers<void>();
  const runtime = createRuntime(new Map([["work", { version: "1", uses: { cpu: 1 }, plugin: {
    async default(_, ctx) {
      await ctx.save("claim");
      previous.resolve(ctx.requestUsage({ gpu: 1 }, { id: "claim", signal: stale.signal }));
      throw new Error("另一分支断线");
    },
    async resume(id, ctx) {
      const claim = ctx.requestUsage({ gpu: 1 }, { id: String(id) });
      stale.abort();
      queue.pauseLimit("gpu", false);
      await claim;
      return queue.usage();
    },
  } }]]), [], queue);
  const run = () => runtime.run([job("work")], "A");
  const detached = assert.rejects(previous.promise, /接续/);
  await assert.rejects(run(), /另一分支断线/);
  assert.deepEqual(queue.usage(), { cpu: 1, gpu: 0 });
  assert.equal(queue.usageRequests()[0]?.status, "paused");
  assert.deepEqual((await run())[0].result, { cpu: 0, gpu: 1 });
  await detached;
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
});

for (const change of ["降低 CPU", "扩容 GPU"]) {
  test(`接回前：扩容 CPU 不必重试，${change} 后仅需 GPU 的动作能补位`, { timeout: 5000 }, async t => {
    const queue = createScheduler({ cpu: 2, gpu: 1 });
    const resident = await queue.hold("cache", { cpu: 1 }, t.signal);
    const entered = Promise.withResolvers<void>();
    const reconnect = Promise.withResolvers<void>();
    const runtime = createRuntime(new Map<string, Binding>([
      ["owner", { version: "1", plugin: {
        async default(_, ctx) {
          await ctx.save("claim");
          const request = ctx.requestUsage({ cpu: 1, gpu: 1 }, { id: "claim" });
          await Promise.race([request, Promise.reject(new Error("断线"))]);
        },
        async resume() {
          entered.resolve();
          await reconnect.promise;
          return null;
        },
      } }],
      ["work", { version: "1", plugin: { async default(_, ctx) {
        assert(!ctx.setUsage({ gpu: 1 }).ok);
        const retry = ctx.wait();
        queue.setLimit("cpu", 3); // 原申请仍能竞争 GPU。
        assert.equal(await Promise.race([retry, setImmediate("pending")]), "pending");
        assert.deepEqual(queue.usage(), { cpu: 1, gpu: 0 });
        if (change === "降低 CPU") queue.setLimit("cpu", 1);
        else queue.setLimit("gpu", 2);
        await retry;
        assert(ctx.setUsage({ gpu: 1 }).ok);
        return queue.usage();
      } } }],
    ]), [], queue);
    const owner = () => runtime.run([job("owner", "owner")], "A", t.signal);
    t.after(() => {
      resident.release();
      assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
    });
    queue.pauseLimit("cpu", true);
    await assert.rejects(owner(), /断线/);
    const resumed = owner();
    try {
      await Promise.race([entered.promise, resumed]);
      queue.pauseLimit("cpu", false);
      const [peer] = await runtime.run([job("peer")], "B", t.signal);
      assert.deepEqual(peer.result, { cpu: 1, gpu: 1 });
    } finally {
      queue.cancelUsage("claim");
      reconnect.resolve();
      await resumed;
    }
  });
}

test("同池不同目标：撤销后才 wait 仍能重试，另一池共享的竞争依据继续有效", { timeout: 5000 }, async t => {
  const queue = createScheduler({ cpu: 1, gpu: 2 });
  const ids = ["A", "D", "B", "E", "C"];
  const contexts = new Map<string, Context>();
  const ready = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  async function connected(id: Json, ctx: Context) {
    contexts.set(String(id), ctx);
    if (contexts.size === ids.length) ready.resolve();
    await finish.promise;
    return null;
  }
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(input, ctx) {
      if (input !== "A" && input !== "D") return connected(input, ctx);
      await ctx.save(input);
      const request = ctx.requestUsage(input === "A" ? { cpu: 1, gpu: 1 } : { gpu: 1 }, { id: input });
      await Promise.race([request, Promise.reject(new Error("断线"))]);
    },
    resume: connected,
  } }]]), [], queue);
  const run = (id: string) => runtime.run([job(id)], id, t.signal);
  queue.pauseLimit("gpu", true);
  for (const id of ["A", "D"]) await assert.rejects(run(id), /断线/);
  const pending = ids.map(run);
  t.after(async () => {
    finish.resolve();
    await Promise.allSettled(pending);
  });
  await Promise.race([ready.promise, ...pending]);
  const b = contexts.get("B"), e = contexts.get("E"), c = contexts.get("C");
  assert(b && e && c);
  queue.block("D");
  queue.pauseLimit("gpu", false);
  assert(!b.setUsage({ gpu: 2 }).ok); // 只靠 A 就足以拒绝 B。
  queue.unblock("D");
  assert(!e.setUsage({ gpu: 1 }).ok); // E 的拒绝同时依赖 A 和 D。
  assert(!c.setUsage({ gpu: 1 }).ok); // C 先和 E 等同一池，改试 CPU 时不能拆掉 E 的登记。
  assert(!c.setUsage({ cpu: 1 }).ok); // 现在 C 与 E 共用 A，但不依赖 D。
  assert.equal(queue.cancelUsage("D"), "cancelled");
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
  await e.wait();
  assert(!b.setUsage({ gpu: 2 }).ok);
  const cpu = c.wait();
  assert.equal(await Promise.race([cpu, setImmediate("pending")]), "pending", "撤销 D 不影响只等 A 的 C");
  // A 也申请了 GPU。先等撤销 A 唤醒 C，避免 E 改变 GPU 余量掩盖漏通知。
  assert.equal(queue.cancelUsage("A"), "cancelled");
  await cpu;
  assert(e.setUsage({ gpu: 1 }).ok);
  assert(c.setUsage({ cpu: 1 }).ok);
  assert.deepEqual(queue.usage(), { cpu: 1, gpu: 1 });
  finish.resolve();
  await Promise.all(pending);
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
});

test("预中止也保留撤销事实，恢复后不能按原号再分配", async () => {
  const queue = createScheduler({ gpu: 1 });
  const registry = new Map<string, Binding>([["work", { version: "1", plugin: {
    async default(_, ctx) {
      await ctx.save("r");
      await ctx.requestUsage({ gpu: 1 }, { id: "r", signal: AbortSignal.abort() });
    },
    async resume(_, ctx) {
      await assert.rejects(ctx.requestUsage({ gpu: 1 }, { id: "r" }), { code: "cancelled" });
      return ctx.cancelUsage("r");
    },
  } }]]);
  const first = createRuntime(registry, [], queue);
  await assert.rejects(first.run([job("r")], "A"), { code: "cancelled" });
  assert.equal(queue.usageRequests()[0]?.status, "cancelled");
  const copy = createScheduler({}, queue.snapshot());
  const runtime = createRuntime(registry, first.snapshot(), copy);
  assert.equal((await runtime.run([job("r")], "A"))[0].result, "cancelled");
  assert.equal(copy.usage().gpu, 0);
});

test("同轮归还后立即增额，不能抢走另一动作排队取得的份额", { timeout: 5000 }, async t => {
  const queue = createScheduler({ gpu: 1 });
  const requested = Promise.withResolvers<void>();
  let notified = false;
  const bindings = new Map<string, Binding>([
    ["owner", { version: "1", uses: { gpu: 1 }, plugin: { async default(_, ctx) {
      await requested.promise;
      assert.equal(ctx.cancelUsage("peer"), "missing", "动作不能撤销其他票的等待");
      assert(ctx.setUsage({}).ok);
      assert(!ctx.setUsage({ gpu: 1 }).ok);
      assert.equal(queue.cancelUsage("peer"), "granted");
      assert.equal(notified, false, "已入账，但插件尚未收到通知");
      return null;
    } } }],
    ["work", { version: "1", plugin: { async default(_, ctx) {
      const claim = ctx.requestUsage({ gpu: 1 }, { id: "peer" });
      requested.resolve();
      await claim;
      notified = true;
      return queue.usage().gpu;
    } } }],
  ]);
  const runtime = createRuntime(bindings, [], queue);
  t.after(async () => {
    requested.resolve();
    await runtime.drain();
  });
  const rows = await runtime.run([job("owner", "owner"), job("peer")], "A", t.signal);
  assert.equal(rows[1].result, 1);
  assert.equal(queue.usage().gpu, 0);
});

test("只撤销当前申请；超时、信号、手动撤销均保留原占用", async () => {
  const queue = createScheduler({ cpu: 1, gpu: 1 });
  queue.pauseLimit("gpu", true);
  const runtime = createRuntime(new Map([["work", { version: "1", uses: { cpu: 1 }, plugin: {
    async default(_, ctx) {
      const event = new AbortController();
      const stopped = ctx.requestUsage({ gpu: 1 }, { id: "event", signal: event.signal });
      event.abort();
      await assert.rejects(stopped, { code: "cancelled" });
      const manual = ctx.requestUsage({ gpu: 1 }, { id: "manual" });
      assert.equal(ctx.cancelUsage("manual"), "cancelled");
      await assert.rejects(manual, { code: "cancelled" });
      await assert.rejects(ctx.requestUsage({ gpu: 1 }, { id: "timer", timeoutMs: 1 }), error =>
        error instanceof Error && "code" in error && error.code === "cancelled" &&
        error.cause instanceof DOMException && error.cause.name === "TimeoutError");
      assert.deepEqual(queue.usage(), { cpu: 1, gpu: 0 });
      queue.pauseLimit("gpu", false);
      await assert.rejects(ctx.requestUsage({ gpu: 1 }, { id: "zero", timeoutMs: 0 }), { code: "cancelled" });
      await ctx.requestUsage({ gpu: 1 }, { id: "final" });
      assert.deepEqual(queue.usage(), { cpu: 0, gpu: 1 });
      return null;
    },
  } }]]), [], queue);
  await runtime.run([job("work")], "abort");
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
});

test("降额结束两类等待而不撤回原票；扩容和恢复不能再次发出", { timeout: 5000 }, async t => {
  const queue = createScheduler({ gpu: 3 });
  const owner = Promise.withResolvers<Context>();
  const finish = Promise.withResolvers<void>();
  const registry = new Map<string, Binding>([
    ["owner", { version: "1", uses: { gpu: 2 }, plugin: { async default(_, ctx) {
      owner.resolve(ctx);
      await finish.promise;
      return null;
    } } }],
    ["work", { version: "1", uses: { gpu: 2 }, plugin: { default: () => assert.fail("超限任务被派发") } }],
    ["replace", { version: "1", plugin: { async default(_, ctx) {
      await assert.rejects(ctx.requestUsage({ gpu: 2 }, { id: "replace" }), { code: "exceeded" });
      return null;
    } } }],
  ]);
  const runtime = createRuntime(registry, [], queue);
  const holding = runtime.run([job("hold", "owner")], "holder", t.signal);
  const ctx = await owner.promise;
  const initial = assert.rejects(runtime.run([job("initial")], "i", t.signal), { code: "exceeded" });
  const replacement = runtime.run([job("replace", "replace")], "d", t.signal);
  t.after(async () => {
    finish.resolve();
    await Promise.allSettled([holding, initial, replacement]);
  });
  while (runtime.status("i", "initial") !== "queued" ||
    !queue.usageRequests().some(r => r.requestId === "replace" && r.status === "pending")) {
    await setImmediate(undefined, { signal: t.signal });
  }
  queue.pauseLimit("gpu", true);
  queue.setLimit("gpu", 0);
  assert.equal(runtime.status("i", "initial"), "failed");
  assert.equal(queue.usage().gpu, 2);
  assert(ctx.setUsage({ gpu: 1 }).ok);
  const denied = ctx.setUsage({ gpu: 2 });
  assert(!denied.ok && denied.exceeded);
  await assert.rejects(ctx.requestUsage({ gpu: 2 }, { id: "more" }), { code: "exceeded" });
  await assert.rejects(runtime.run([job("new")], "zero"), /初始额度不足/);
  assert.equal(queue.usage().gpu, 1);
  const copy = createScheduler({}, queue.snapshot());
  const restored = createRuntime(registry, runtime.snapshot(), copy);
  copy.setLimit("gpu", 3);
  copy.pauseLimit("gpu", false);
  await assert.rejects(restored.run([job("initial")], "i"), /已失败/);
  assert.equal(copy.cancelUsage("replace"), "exceeded");
  finish.resolve();
  await Promise.all([initial, replacement, holding]);
  assert.equal(queue.usage().gpu, 0);
});

test("闭环只拒绝新增等待，旧票仍能主动归还", async () => {
  const queue = createScheduler({ cpu: 1, gpu: 1 });
  const first = Promise.withResolvers<void>();
  const registry = new Map<string, Binding>([
    ["cpu", { version: "1", uses: { cpu: 1 }, plugin: { async default(_, ctx) {
      const work = ctx.requestUsage({ gpu: 1 }, { id: "a" });
      first.resolve();
      await work;
      return null;
    } } }],
    ["gpu", { version: "1", uses: { gpu: 1 }, plugin: { async default(_, ctx) {
      await first.promise;
      await assert.rejects(ctx.requestUsage({ cpu: 1 }, { id: "b" }), { code: "deadlock" });
      assert.deepEqual(queue.usage(), { cpu: 1, gpu: 1 });
      assert(ctx.setUsage({}).ok);
      return null;
    } } }],
  ]);
  await createRuntime(registry, [], queue).run([job("a", "cpu"), job("b", "gpu")], "closed");
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
});

test("显式共享键只执行一次；退出和恢复按实际等待者判断，映射沿用原批", { timeout: 5000 }, async t => {
  const queue = createScheduler({ gpu: 1, memory: 8 });
  const stop = new AbortController();
  const requesting = Promise.withResolvers<void>();
  queue.pauseLimit("memory", true);
  let starts = 0;
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    key: () => 1,
    async default(_, ctx) {
      starts++;
      const denied = ctx.setUsage({ gpu: 1 });
      assert(!denied.ok && denied.paused && denied.reasons[0].name === "memory");
      const work = ctx.requestUsage({ gpu: 1 }, { id: "shared" });
      requesting.resolve();
      await work;
      return queue.usage();
    },
  } }]]), [], queue);
  const schedule = { resources: { preview: { gpu: 1, memory: 8 } }, map: { gpu: "preview" } };
  const original = assert.rejects(runtime.run([job("job")], "A", stop.signal, schedule), /取消/);
  await requesting.promise;
  const peer = runtime.run([job("job")], "B");
  while (runtime.status("B", "job") !== "running") await setImmediate(undefined, { signal: t.signal });
  queue.block("B");
  stop.abort();
  await original;
  queue.pauseLimit("memory", false);
  await setImmediate();
  assert.equal(queue.inspect()[0].request?.status, "paused");
  queue.unblock("B");
  assert.deepEqual((await peer)[0].result, { gpu: 1, memory: 8 });
  assert.equal(starts, 1);
});
