import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Binding, Json, Task } from "../../plugins/contracts/model.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { createScheduler } from "../../plugins/execution/scheduling/scheduler.ts";

function task(id: string, action: string, input: Json = id): Task {
  return { id, action, input, sources: {} };
}

// 等实际状态变化，不靠固定延迟判断派发次序。
async function until(ready: () => boolean) {
  const signal = AbortSignal.timeout(5000);
  while (!ready()) await setImmediate(undefined, { signal });
}

test("共享尚有余量时批内上限仍生效，另一批可实际占用剩余额度", { timeout: 5000 }, async t => {
  const queue = createScheduler({ gpu: 2 });
  const finish = Promise.withResolvers<void>();
  const starts: Json[] = [];
  const runtime = createRuntime(new Map([["render", {
    version: "1", uses: { gpu: 1 }, plugin: { async default(id) {
      starts.push(id);
      if (id !== "second") await finish.promise;
      return id;
    } },
  }]]), [], queue);
  const first = runtime.run([task("first", "render"), task("second", "render")], "A", t.signal, { limits: { gpu: 1 } });
  const pending = [first];
  t.after(async () => {
    finish.resolve();
    await Promise.allSettled(pending);
  });
  const shortage = (id: string) => queue.inspect().find(row => row.id === id)?.reasons[0];
  await until(() => shortage("second") !== undefined);
  assert.equal(shortage("second")?.scope, "batch");
  pending.push(runtime.run([task("peer", "render")], "B", t.signal));
  await until(() => starts.includes("peer"));
  pending.push(runtime.run([task("later", "render")], "C", t.signal));
  await until(() => shortage("later") !== undefined);
  assert.equal(shortage("later")?.scope, "shared");
  assert.deepEqual(starts, ["first", "peer"]);
  finish.resolve();
  await Promise.all(pending);
  assert.equal(queue.usage().gpu, 0);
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
  restored.pauseLimit("gpu", false);
  await run(runtime, "c");
  assert.deepEqual(started, ["c"], "未接回的前项不能占票或挡住补位");
  await Promise.all([run(runtime, "b"), run(runtime, "a")]);
  assert.deepEqual(started, ["c", "a", "b"], "补位后按原队序执行，不按接回次序发票");
  assert.equal(restored.usage().gpu, 0);
});

test("单项清理保留批内池，整批退出后同号可换上限", async () => {
  const queue = createScheduler({ cpu: 2 });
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
});

test("wait 只响应相关额度变化，不漏掉等待前的归还，暂停期间仍可取消", { timeout: 5000 }, async () => {
  const scheduler = createScheduler({ cpu: 1, gpu: 1, memory: 1 });
  const signal = new AbortController().signal;
  const gpu = await scheduler.hold("device", { gpu: 1 }, signal);
  const memory = await scheduler.hold("model", { memory: 1 }, signal);
  const attempts: string[][] = [];
  const runtime = createRuntime(new Map([["work", {
    version: "1", uses: { cpu: 1 }, plugin: { async default(input, ctx) {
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
