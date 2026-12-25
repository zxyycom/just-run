import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { compose, object, type Binding, type Json, type Plugin, type Task } from "../../packages/runtime/core/model.ts";
import { createRuntime } from "../../packages/runtime/core/runtime.ts";
import { createScheduler } from "../../packages/runtime/scheduling/scheduler.ts";

function task(id: string, action: string, input: Json = id): Task {
  return { id, action, input, sources: {} };
}

// 等实际状态变化，不靠固定延迟判断派发次序。
async function until(ready: () => boolean) {
  const signal = AbortSignal.timeout(5000);
  while (!ready()) await setImmediate(undefined, { signal });
}

test("区分批内和共享上限，取消收尾与降额不抢占，独立池仍可补位", { timeout: 5000 }, async () => {
  const scheduler = createScheduler({ gpu: 2, cpu: 1 });
  const events: string[] = [];
  const finishA = Promise.withResolvers<void>();
  const finishCleanup = Promise.withResolvers<void>();
  const worker: Plugin = {
    async default(id, ctx) {
      events.push("+" + id);
      if (id === "a1") await finishA.promise;
      if (id === "b") {
        await once(ctx.signal, "abort");
        events.push("b 收尾");
        await finishCleanup.promise;
      }
      events.push("-" + id);
      return id;
    },
  };
  const registry = new Map<string, Binding>([
    ["render", { version: "1", uses: { gpu: 1 }, plugin: worker }],
    ["count", { version: "1", uses: { cpu: 1 }, plugin: worker }],
  ]);
  const runtime = createRuntime(registry, [], scheduler);
  const blocked = (id: string) => scheduler.inspect().find(row => row.id === id)?.reasons.find(r => r.name === "gpu");

  const a = runtime.run([task("a1", "render"), task("a2", "render")], "A", undefined, { limits: { gpu: 1 } });
  await until(() => blocked("a2") !== undefined);
  assert.equal(blocked("a2")?.scope, "batch", "共享还有空位，A 已达批内上限");
  const stop = new AbortController();
  const b = runtime.run([task("b", "render")], "B", stop.signal);
  await until(() => events.includes("+b"));
  const c = runtime.run([task("c", "render")], "C");
  await until(() => blocked("c") !== undefined);
  assert.equal(blocked("c")?.scope, "shared", "A、B 一起占满共享 GPU");

  const cancelled = assert.rejects(b, { name: "AbortError" });
  stop.abort();
  await until(() => events.includes("b 收尾"));
  assert.equal(scheduler.usage().gpu, 2, "取消通知不能释放收尾中的占用");
  scheduler.setLimit("gpu", 1);
  events.push("GPU 降至 1");
  assert.equal(scheduler.usage().gpu, 2, "降额不抢占");
  finishCleanup.resolve();
  await cancelled;
  await until(() => scheduler.usage().gpu === 1);
  await runtime.run([task("cpu", "count")], "D");
  assert.equal(blocked("c")?.limit, 1, "降额后归还一份仍占满 GPU");

  events.push("GPU 升至 2");
  scheduler.setLimit("gpu", 2);
  await c;
  finishA.resolve();
  await a;
  assert.deepEqual(events, [
    "+a1", "+b", "b 收尾", "GPU 降至 1", "-b", "+cpu", "-cpu",
    "GPU 升至 2", "+c", "-c", "-a1", "+a2", "-a2",
  ], "降额后只有 CPU 能补位，升额放行 C，A 仍须逐项执行");
  assert.equal(scheduler.usage().gpu, 0);
});

test("额度暂停时保留原占用，通知后重试并让出唯一额度给子调用", { timeout: 5000 }, async () => {
  const scheduler = createScheduler({ cpu: 1, gpu: 1 });
  scheduler.pauseLimit("gpu", true);
  const events: string[] = [];
  const parent: Plugin = {
    async default(input, ctx) {
      assert(object(input));
      events.push("+父");
      const denied = ctx.setUsage({ gpu: 1 });
      assert(!denied.ok && denied.paused && !denied.exceeded);
      assert.deepEqual(denied.reasons, [{ name: "gpu", scope: "shared", used: 0, limit: 1, amount: 1, paused: true }]);
      events.push("等 GPU");
      await ctx.wait();
      events.push("重试");
      assert(ctx.setUsage({ gpu: 1 }).ok, "恢复后应能重试");
      assert.equal(scheduler.usage().cpu, 0, "替换占用后应归还 CPU");
      assert.equal(scheduler.usage().gpu, 1);

      const child = ctx.call(input.child);
      await until(() => scheduler.inspect().some(row => row.action === "child" && row.reasons.length > 0));
      assert(ctx.setUsage({}).ok);
      events.push("父让出");
      const value = await child;
      events.push("-父");
      return value;
    },
  };
  const registry = new Map<string, Binding>([
    ["parent", { version: "1", uses: { cpu: 1 }, slots: ["/child"], plugin: parent }],
    ["child", { version: "1", uses: { gpu: 1 }, plugin: {
      default(input) {
        events.push("+子");
        assert.equal(scheduler.usage().gpu, 1, "子项须实际取得唯一的 GPU");
        events.push("-子");
        return input;
      },
    } }],
  ]);
  const runtime = createRuntime(registry, [], scheduler);
  const run = runtime.run([task("job", "parent", { child: { $child: 42 } })], "nested");
  await until(() => events.includes("等 GPU"));
  assert.equal(events.at(-1), "等 GPU", "额度未变时不得提前重试");
  assert.equal(scheduler.usage().cpu, 1, "申请失败和等待都应保留原占用");
  assert.equal(scheduler.usage().gpu, 0);
  scheduler.pauseLimit("gpu", false);
  assert.deepEqual(await run, [{ id: "job", result: 42 }]);
  assert.deepEqual(events, ["+父", "等 GPU", "重试", "父让出", "+子", "-子", "-父"]);
  assert.equal(scheduler.usage().gpu, 0);
});

test("未接回的初次申请可被补位，剩余工作重开后按原队序派发", { timeout: 5000 }, async () => {
  const started: Json[] = [];
  const registry = new Map<string, Binding>([["work", {
    version: "1", uses: { gpu: 1 }, plugin: { default(input) { started.push(input); return input; } },
  }]]);
  const queue = createScheduler({ gpu: 1 });
  queue.pauseLimit("gpu", true);
  const first = createRuntime(registry, [], queue);
  const stop = new AbortController();
  const run = (runtime: typeof first, id: string, signal?: AbortSignal) =>
    runtime.run([task("job", "work", id)], id, signal);
  const stopped = ["a", "b", "c"].map(id => assert.rejects(run(first, id, stop.signal), /取消/));
  await until(() => queue.inspect().length === 3);
  stop.abort("shutdown");
  await Promise.all(stopped);
  await first.drain();

  const restored = createScheduler({}, queue.snapshot());
  const runtime = createRuntime(registry, first.snapshot(), restored);
  const selected = (ids: string[]) => Object.fromEntries(
    restored.inspect(new Set(ids)).map(row => [row.batchId, row.status]),
  );
  assert.deepEqual(restored.pausedLimits(), ["gpu"]);
  restored.pauseLimit("gpu", false);
  assert.deepEqual(selected(["c", "a", "b"]), { a: "pending", b: "pending", c: "pending" });
  await run(runtime, "c");
  assert.deepEqual(selected(["c", "b"]), { b: "pending", c: "succeeded" }, "未接回的前项不能占票或挡住补位");
  assert.throws(() => restored.cleanup("b"), /终态/);
  runtime.cleanup("c");
  restored.disposeBatch("c");
  assert.deepEqual(selected(["c", "a"]), { a: "pending" });
  const reopened = createScheduler({}, restored.snapshot());
  const resumed = createRuntime(registry, runtime.snapshot(), reopened);
  await Promise.all([run(resumed, "b"), run(resumed, "a")]);
  assert.deepEqual(started, ["c", "a", "b"], "补位后按原队序执行，不按接回次序发票");
});

test("共享工作按等待者决定能否启动，批次清理不影响其他批次的暂停", { timeout: 5000 }, async () => {
  const queue = createScheduler({ cpu: 1 });
  queue.pauseLimit("cpu", true);
  const starts: Json[] = [];
  const registry = new Map<string, Binding>([["work", {
    version: "1", uses: { cpu: 1 }, plugin: {
      key: input => input === "b" ? "a" : input,
      default(input) { starts.push(input); return input; },
    },
  }]]);
  const engine = createRuntime(registry, [], queue);
  const policy = { limits: { cpu: 1 } };
  const job = engine.run([task("a", "work"), task("b", "work")], "jobs", undefined, policy);
  await until(() => engine.status("jobs", "b") === "queued");
  policy.limits.cpu = 2;
  assert.throws(() => queue.check([], registry, "jobs", policy), /不一致/);
  queue.pauseLimit("cpu", false);
  queue.pause("jobs", "a");
  assert.equal(queue.inspect()[0].status, "pending", "仍有等待者时共享调用应可以补位");
  queue.block("jobs");
  queue.pause("jobs", "b");
  queue.unblock("jobs");
  await setImmediate();
  assert.deepEqual(starts, [], "解除批次暂停不可抵消逐项暂停");
  queue.resume("jobs", "b");
  assert.deepEqual((await job).map(row => row.result), ["a", "a"]);
  const removed = { limits: { cpu: 1 }, priority: 0 };
  await assert.rejects(engine.run([task("a", "work")], "jobs", undefined, removed), /\/schedule\/priority/,
    "复用同批同键结果前也须拒绝旧策略");
  assert.deepEqual(starts, ["a"]);
  queue.block("other");
  engine.cleanup("jobs");
  queue.disposeBatch("jobs");
  const remaining = engine.run([task("next", "work")], "other");
  await until(() => engine.status("other", "next") === "queued");
  await engine.run([task("a", "work", "again")], "jobs");
  assert.deepEqual(starts, ["a", "again"], "清理后同号可再派发，其他批次仍须暂停");
  queue.unblock("other");
  assert.equal((await remaining)[0].result, "next");
});

test("单项清理保留批内池，整批退出后同号可换上限", async () => {
  const samples: number[] = [];
  const queue = createScheduler({ cpu: 2 }, undefined, (_, free) => samples.push(free.cpu));
  const registry = new Map<string, Binding>([["work", {
    version: "1", uses: { cpu: 1 }, plugin: { default(_, ctx) { return ctx.setUsage({ cpu: 2 }).ok; } },
  }]]);
  const runtime = createRuntime(registry, [], queue);
  queue.check([], registry, "peer", { limits: { cpu: 2 } });
  const retained = queue.snapshot().state.limits;
  for (const cpu of [1, 2]) {
    const [row] = await runtime.run([task("job", "work")], "jobs", undefined, { limits: { cpu } });
    assert.equal(row.result, cpu === 2);
    runtime.cleanup("jobs");
    if (cpu === 1) {
      const before = queue.snapshot();
      queue.cleanup("jobs", "job");
      const after = queue.snapshot();
      assert.equal(after.entries.length, 0);
      assert.deepEqual(after.policies, before.policies);
      assert.deepEqual(after.state.limits, before.state.limits);
    }
    const revision = queue.revision;
    queue.disposeBatch("jobs");
    assert.deepEqual(queue.snapshot().state.limits, retained);
    assert.equal(queue.revision, revision + 1, "即使已没有票，退役批内池也是一次修订");
  }
  assert.deepEqual(samples, [1, 2, 1, 0, 2], "清理批内池不改变共享余额");
});

test("wait 只响应相关额度变化，不漏掉等待前的归还，暂停期间仍可取消", { timeout: 5000 }, async () => {
  const scheduler = createScheduler({ cpu: 1, gpu: 1, memory: 1 });
  const signal = new AbortController().signal;
  const gpu = await scheduler.hold("device", { gpu: 1 }, signal);
  const memory = await scheduler.hold("model", { memory: 1 }, signal);
  const attempts: string[][] = [];
  const runtime = createRuntime(new Map([["work", {
    version: "1", uses: { cpu: 1 }, plugin: { key: input => input, async default(input, ctx) {
      for (let retry = 0; ; retry++) {
        const result = ctx.setUsage({ gpu: 1, memory: 1 });
        if (result.ok) return input;
        assert(retry < 2, "两份额度归还后不应再等待");
        assert(!result.exceeded, "余量不足或暂停不能误报超限");
        attempts.push(result.reasons.map(r => r.name).sort());
        if (retry === 1) gpu.release(); // 申请失败与 wait 之间
        await ctx.wait();
      }
    } },
  }]]), [], scheduler);
  const job = runtime.run([task("job", "work")], "A");
  await until(() => attempts.length > 0);
  scheduler.setLimit("cpu", 2);
  await setImmediate();
  assert.deepEqual(attempts, [["gpu", "memory"]], "调整无关额度不应唤醒等待者");
  const peer = new AbortController();
  const detached = assert.rejects(runtime.run([task("job", "work")], "peer", peer.signal), /取消/);
  await until(() => runtime.status("peer", "job") === "running");
  scheduler.block("peer");
  scheduler.unblock("peer");
  peer.abort();
  await detached;
  assert.equal(attempts.length, 1, "原位置未暂停，其他位置加入、恢复或退出都不应触发重试");
  memory.release();
  await job;
  assert.deepEqual(attempts[1], ["gpu"], "第二项额度变化也应触发重试");

  attempts.length = 0;
  scheduler.pauseLimit("gpu", true);
  const stop = new AbortController();
  const cancelled = assert.rejects(runtime.run([task("stop", "work")], "B", stop.signal), { name: "AbortError" });
  await until(() => attempts.length > 0);
  scheduler.block("B");
  scheduler.pauseLimit("gpu", false);
  await setImmediate();
  assert.equal(attempts.length, 1, "批次暂停期间恢复额度池也不能让插件重试");
  stop.abort();
  await cancelled;
  assert.equal(scheduler.usage().cpu, 0, "暂停期间取消 wait 也须结束并结算原占用");
});

// 临时组合先退出，普通批次仍借用它的子调用。最终回收不能留下指向已删除位置的回执。
async function releaseComposition(status: "done" | "failed" | "cancelled") {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const job = task("read", "read");
  const bindings = new Map<string, Binding>();
  bindings.set("read", { version: "1", uses: { cpu: 1 }, plugin: {
    key: () => 1, async default() { started.resolve(); await finish.promise; return 7; },
  } });
  bindings.set("group", { version: "1", [compose]: true, plugin: {
    async default(_, ctx) { return (await ctx[compose]!([job], bindings, { limits: { cpu: 1 } }))[0].result; },
  } });
  const scheduler = createScheduler({ cpu: 1 });
  const engine = createRuntime(bindings, [], scheduler);
  const stop = new AbortController();
  const first = engine.call("group", null, stop.signal, bindings);
  await started.promise;
  const borrower = new AbortController();
  const other = engine.run([job], "borrower", borrower.signal);
  await until(() => engine.status("borrower", job.id) === "running");
  stop.abort();
  await assert.rejects(first, /取消/);
  assert.equal(scheduler.usage().cpu, 1);
  if (status === "cancelled") borrower.abort();
  if (status === "failed") finish.reject(new Error("读取失败"));
  else finish.resolve();
  if (status === "done") assert.deepEqual(await other, [{ id: job.id, result: 7 }]);
  else await assert.rejects(other, status === "failed" ? /读取失败/ : { name: "AbortError" });
  const saved = scheduler.snapshot();
  assert.deepEqual(saved.policies.map(row => row.batchId), ["borrower"]);
  assert.deepEqual(saved.state.limits, { "shared:cpu": 1 });
  const restored = createRuntime(bindings, engine.snapshot(), createScheduler({}, saved));
  assert.equal(restored.status("borrower", job.id), status);
  engine.cleanup("borrower");
  assert.deepEqual(engine.snapshot(), []);
}

for (const status of ["done", "failed", "cancelled"] as const) {
  test("临时组合先退出，借用方结算后可恢复并清理：" + status, { timeout: 5000 }, () => releaseComposition(status));
}

test("共享余额保留短暂低水位，重启补结算归还额度但不提前通知", { timeout: 5000 }, async () => {
  const remaining: number[] = [];
  const scheduler = createScheduler({ cpu: 100 }, undefined, (_, free) => remaining.push(free.cpu));
  scheduler.setLimit("cpu", 10);
  scheduler.setLimit("cpu", 10);
  scheduler.setLimit("cpu", 100);
  assert.deepEqual(remaining, [10, 100], "同一轮连续调额保留短暂低水位，同值写入不重复提醒");

  let saved: { calls: Json; scheduler: unknown } | undefined;
  const runtime = createRuntime(new Map([["use", {
    version: "1", uses: { cpu: 60 },
    plugin: { async default(_, ctx) {
      const denied = ctx.setUsage({ cpu: 91 });
      assert(!denied.ok && denied.exceeded && denied.reasons[0].scope === "batch", "共享有余额，批内上限仍生效");
      await assert.rejects(ctx.requestUsage({ cpu: 91 }, { id: "over-batch" }), { code: "exceeded" });
      assert(ctx.setUsage({ cpu: 80 }).ok);
      return null;
    } },
  }]]), [], scheduler, async () => {
    if (runtime.status("sample", "hold") === "done") {
      saved ??= { calls: runtime.snapshot(), scheduler: scheduler.snapshot() };
    }
  });
  await runtime.run([task("hold", "use")], "sample", undefined, { limits: { cpu: 90 } });
  assert.deepEqual(remaining, [10, 100, 40, 20, 100], "只跟踪共享余额，拒绝的增量不生效，结算归还");

  // 调用已写入成功结果，调度票据尚未归还。重启补结算也必须让低水位规则复位。
  assert(saved, "应保存结算前的成功结果与调度票据");
  const recovered: { cpu: number; notify: boolean }[] = [];
  const restored = createScheduler({}, saved.scheduler, (_, free, notify) => recovered.push({ cpu: free.cpu, notify }));
  createRuntime(new Map(), saved.calls, restored);
  assert.deepEqual(recovered, [{ cpu: 100, notify: false }], "补结算恢复余量，但不在恢复期间抢先唤醒");
});
