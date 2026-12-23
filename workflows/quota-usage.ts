// node workflows/quota-usage.ts；只使用进程内的合成动作和票据。
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Binding, Context, Task } from "../src/model.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

function job(id: string, action = "work"): Task {
  return { id, action, input: id, sources: {} };
}

await test("获配后、进入动作前取消，旧回执不能删除同键重试", async () => {
  const queue = createScheduler({ gpu: 3 });
  const resident = await queue.hold("cache", { gpu: 1 }, new AbortController().signal);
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
  await assert.rejects(call(stop.signal), { name: "AbortError" });
  await entered.promise;
  const peer = call();
  await setImmediate();
  assert.equal(queue.usage().gpu, 2);
  release.resolve();
  assert.deepEqual(await Promise.all([retry.promise, peer]), [1, 1]);
  resident.release();
  assert.equal(queue.usage().gpu, 0);
});

await test("降额不阻断原单同键接续或结果复用，只拒绝真正的新票", async () => {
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

await test("获配保存失败时，同号重入也不能先交付成功", async () => {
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
  const replay = request(await context.promise).then(() => true, () => false);
  fail.resolve();
  await failed;
  assert.equal(await replay, false);
  assert.equal(queue.usage().gpu, 1, "保存失败保留已获配票据供恢复");
});

await test("登记保存未确认时撤销，动作必须看到写入失败而非撤销回执", async () => {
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

await test("已存进度的动作异常退出，同进程按原号接回，旧信号不能撤销新等待", async () => {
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
  const detached = assert.rejects(previous.promise);
  await assert.rejects(run(), /另一分支断线/);
  assert.deepEqual(queue.usage(), { cpu: 1, gpu: 0 });
  assert.equal(queue.usageRequests()[0]?.status, "paused");
  assert.deepEqual((await run())[0].result, { cpu: 0, gpu: 1 });
  await detached;
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
});

for (const queued of [false, true]) for (const release of ["暂停原项", "暂停另一池", "降额", "撤销"]) {
  await test(`接回前的保护解除：${release}后${queued ? "排队项" : "立即尝试"}能补位，不依赖实际归还`, async t => {
    const queue = createScheduler({ cpu: 2, gpu: 1, disk: 2 });
    const stop = new AbortController();
    const resident = await queue.hold("cache", { cpu: 1 }, stop.signal);
    const deadline = setTimeout(() => stop.abort(new Error("等待接回或补位超时")), 5_000);
    t.after(() => {
      clearTimeout(deadline);
      resident.release();
      assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0, disk: 0 });
    });
    const entered = Promise.withResolvers<void>();
    const reconnect = Promise.withResolvers<void>();
    const attempted = Promise.withResolvers<void>();
    const target = { cpu: 1, gpu: 1 };
    let waits = 0;
    const runtime = createRuntime(new Map<string, Binding>([
      ["owner", { version: "1", plugin: {
        async default(_, ctx) {
          await ctx.save("claim");
          await Promise.race([ctx.requestUsage(target, { id: "claim" }), Promise.reject(new Error("断线"))]);
        },
        async resume(_, ctx) {
          entered.resolve();
          await reconnect.promise;
          await assert.rejects(ctx.requestUsage(target, { id: "claim" }), { code: "cancelled" });
          return null;
        },
      } }],
      ["work", { version: "1", plugin: { async default(_, ctx) {
        if (queued) {
          const request = ctx.requestUsage({ gpu: 1 }, { id: "peer" });
          attempted.resolve();
          await request;
        } else while (!ctx.setUsage({ gpu: 1 }).ok) {
          waits++;
          attempted.resolve();
          await ctx.wait();
        }
        return queue.usage();
      } } }],
    ]), [], queue);
    const owner = () => runtime.run([job("owner", "owner")], "A", stop.signal);
    queue.pauseLimit("cpu", true);
    await assert.rejects(owner(), /断线/);
    const resumed = owner();
    const pending = [resumed];
    try {
      await Promise.race([entered.promise, resumed]);
      queue.pauseLimit("cpu", false);
      const peer = runtime.run([job("peer")], "B", stop.signal);
      pending.push(peer);
      await Promise.race([attempted.promise, peer]);
      queue.setLimit("disk", 1);
      await setImmediate(); // 让无关池触发的派发和可能的错误重试先完成。
      const { entries } = queue.admissionQueue();
      assert.deepEqual(entries.map(row => [row.id, row.reasons.map(reason => reason.kind)]),
        queued ? [["owner", ["delivery"]], ["peer", ["quota"]]] : [["owner", ["delivery"]]]);
      assert.equal(runtime.status("B", "peer"), "running", "尚未接回的原申请有权先用 GPU");
      assert.deepEqual(queue.usage(), { cpu: 1, gpu: 0, disk: 0 });
      assert.equal(waits, queued ? 0 : 1, "无关池变化不应唤醒等待者");
      if (release === "暂停原项") queue.block("A");
      else if (release === "暂停另一池") queue.pauseLimit("cpu", true);
      else if (release === "降额") queue.setLimit("cpu", 1); // 目标仍合法，但已没有 CPU 余量。
      else assert.equal(queue.cancelUsage("claim"), "cancelled");
      assert.deepEqual((await peer)[0].result, { cpu: 1, gpu: 1, disk: 0 });
    } finally {
      queue.cancelUsage("claim");
      reconnect.resolve();
      await Promise.allSettled(pending); // 失败时也等两方退出，保留最先失败的断言。
    }
    await resumed;
  });
}

await test("预中止也保留撤销事实，恢复后不能按原号再分配", async () => {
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

await test("待核对的原票不能作为持有并等待时的释放出口", async () => {
  const queue = createScheduler({ cpu: 1, gpu: 1 });
  const registry = new Map<string, Binding>([
    ["hold", { version: "1", uses: { gpu: 1 }, plugin: { async default(_, ctx) {
      await ctx.save("external");
      throw new Error("断线");
    } } }],
    ["work", { version: "1", uses: { cpu: 1 }, plugin: { async default(_, ctx) {
      const work = ctx.requestUsage({ gpu: 1 }, { id: "wait" });
      const reason = queue.inspect().find(row => row.id === "wait")?.request?.reason;
      ctx.cancelUsage("wait");
      await assert.rejects(work, { code: "cancelled" });
      return reason ?? "unknown";
    } } }],
  ]);
  const runtime = createRuntime(registry, [], queue);
  await assert.rejects(runtime.run([job("hold", "hold")], "A"), /断线/);
  await assert.rejects(runtime.run([job("hold", "hold")], "A"), /核对/);
  assert.equal(runtime.status("A", "hold"), "unconfirmed");
  // 和常驻票相同：依赖外部确认，不是已证明的闭环，不能把它当作可自行完成。
  assert.equal((await runtime.run([job("wait")], "B"))[0].result, "external");
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 1 });
});

await test("同轮释放后，初次与动态按登记顺序获配，立即增量不能插队", async () => {
  const queue = createScheduler({ gpu: 1 });
  const order: string[] = [];
  const owner = Promise.withResolvers<Context>();
  const release = Promise.withResolvers<void>();
  const bindings = new Map<string, Binding>([
    ["owner", { version: "1", uses: { gpu: 1 }, plugin: {
      async default(_, ctx) { owner.resolve(ctx); await release.promise; return null; },
    } }],
    ["work", { version: "1", plugin: { async default(input, ctx) {
      await ctx.requestUsage({ gpu: 1 }, { id: String(input) });
      order.push(String(input));
      return null;
    } } }],
    ["initial", { version: "1", uses: { gpu: 1 }, plugin: {
      default(input) { order.push(String(input)); return null; },
    } }],
  ]);
  const runtime = createRuntime(bindings, [], queue);
  const holding = runtime.run([job("holding", "owner")], "owner");
  const ctx = await owner.promise;
  const signal = AbortSignal.timeout(5_000);
  const pending = [holding];
  try {
    // 按实际登记设置竞争次序，不假定动作能在一个事件循环内开始。
    for (const task of [job("dynamic"), job("initial", "initial"), job("later")]) {
      pending.push(runtime.run([task], task.id));
      while (!queue.admissionQueue().entries.some(row => row.id === task.id &&
        (task.action === "initial" ? row.kind === "start" : row.kind === "usage"))) {
        await setImmediate(undefined, { signal });
      }
    }
    assert.equal(ctx.cancelUsage("dynamic"), "missing", "动作不能撤销其他票的等待");
    assert(ctx.setUsage({}).ok);
    assert(!ctx.setUsage({ gpu: 1 }).ok);
    assert.equal(queue.cancelUsage("dynamic"), "granted", "已入账但插件仍未收到通知");
    assert.deepEqual(order, []);
  } finally {
    release.resolve();
    await Promise.all(pending);
  }
  assert.deepEqual(order, ["dynamic", "initial", "later"]);
  assert.equal(queue.usage().gpu, 0);
});

await test("只撤销当前申请；超时、信号、手动撤销均保留原占用", async () => {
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
      assert.equal(queue.cancelUsage("manual"), "cancelled");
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
  assert.deepEqual(Object.fromEntries(queue.usageRequests().map(r => [r.requestId, r.status])), {
    event: "cancelled", manual: "cancelled", timer: "cancelled", zero: "cancelled", final: "granted",
  });
  assert.deepEqual(queue.usage(), { cpu: 0, gpu: 0 });
});

await test("降额结束两类等待而不撤回原票；扩容和恢复不能再次发出", async () => {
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
  const holding = runtime.run([job("hold", "owner")], "holder");
  const ctx = await owner.promise;
  const initial = assert.rejects(runtime.run([job("initial")], "i"), { code: "exceeded" });
  const replacement = runtime.run([job("replace", "replace")], "d");
  await setImmediate();
  assert.equal(queue.inspect().find(r => r.batchId === "d")?.request?.status, "pending");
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

await test("闭环只拒绝新增等待，旧票仍能主动归还", async () => {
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

await test("显式共享键只执行一次；退出和恢复按实际等待者判断，映射沿用原批", async () => {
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
  await setImmediate();
  queue.block("B");
  stop.abort();
  await original;
  queue.setLimit("memory", 16);
  assert.equal(queue.inspect()[0].reasons[0].paused, true);
  queue.pauseLimit("memory", false);
  await setImmediate();
  assert.equal(queue.inspect()[0].request?.status, "paused");
  queue.unblock("B");
  assert.deepEqual((await peer)[0].result, { gpu: 1, memory: 8 });
  assert.equal(starts, 1);
});

// 同样的 N 项、同一份在途占用，持有者最后归还；只对比请求方式和实际候选工作量。
async function contention(count: number, queued: boolean) {
  const queue = createScheduler({ gpu: 1 });
  const held = await queue.hold("initial", { gpu: 1 }, new AbortController().signal);
  let attempts = 0;
  const grants: string[] = [];
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(input, ctx) {
      const id = String(input);
      if (queued) {
        attempts++;
        await ctx.requestUsage({ gpu: 1 }, { id });
      } else {
        for (;;) {
          attempts++;
          if (ctx.setUsage({ gpu: 1 }).ok) break;
          await ctx.wait();
        }
      }
      assert.equal(queue.usage().gpu, 1);
      grants.push(id);
      return id;
    },
  } }]]), [], queue);
  const jobs = Array.from({ length: count }, (_, i) => job(String(i)));
  const before = queue.admissionChecks;
  const work = runtime.run(jobs, "queue");
  await setImmediate();
  assert.equal(attempts, count);
  if (queued) assert.equal(queue.usageRequests().length, count, "放行前每项都已登记");
  held.release();
  await work;
  assert.deepEqual(grants, jobs.map(t => t.id));
  if (queued) assert.equal(queue.usageRequests().filter(r => r.status === "granted").length, count);
  assert.equal(queue.usage().gpu, 0);
  return { count, queued, attempts, grants: grants.length, checksIncludingInitial: queue.admissionChecks - before };
}

await test("单池争用：每项只登记一次，候选重查不能随争用退化成整队重试", async () => {
  for (const count of [64, 256]) {
    const retry = await contention(count, false);
    const queued = await contention(count, true);
    console.log({ retry, queued });
    assert(retry.attempts >= count * 2, "每项都须经历首次不足和至少一次重试");
    assert.equal(queued.attempts, count);
    assert(queued.checksIncludingInitial >= count * 2 && queued.checksIncludingInitial <= count * 5,
      "候选计数应包含初次和动态获配，且不能逐轮重扫全队");
  }
});
