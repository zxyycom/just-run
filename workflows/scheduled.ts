// 在 Just Run 仓根目录手动运行：node workflows/scheduled.ts
import assert from "node:assert/strict";
import { once } from "node:events";
import { setImmediate } from "node:timers/promises";
import { object, type Binding, type Json, type Plugin, type Task } from "../src/model.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

function task(id: string, action: string, input: Json = id): Task {
  return { id, action, input, sources: {} };
}

// 等到可观察的状态再推进；末尾的超时只负责让死锁以非零状态退出。
async function until(ready: () => boolean) {
  while (!ready()) await setImmediate();
}

async function batches() {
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

  const cancelled = assert.rejects(b);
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
  console.log("跨批、取消与调额", events.join(" → "));
}

async function nested() {
  const scheduler = createScheduler({ cpu: 1, gpu: 0 });
  const events: string[] = [];
  const parent: Plugin = {
    async default(input, ctx) {
      assert(object(input));
      events.push("+父");
      const denied = ctx.setUsage({ gpu: 1 });
      assert(!denied.ok);
      assert.deepEqual(denied.reasons, [{ name: "gpu", scope: "shared", used: 0, limit: 0, amount: 1 }]);
      events.push("等 GPU");
      await ctx.wait();
      events.push("重试");
      assert(ctx.setUsage({ gpu: 1 }).ok, "调额后应能重试");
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
  scheduler.setLimit("gpu", 1);
  assert.deepEqual(await run, [{ id: "job", result: 42 }]);
  assert.deepEqual(events, ["+父", "等 GPU", "重试", "父让出", "+子", "-子", "-父"]);
  assert.equal(scheduler.usage().gpu, 0);
  console.log("重试与嵌套让出", events.join(" → "));
}

async function availability() {
  const remaining: number[] = [];
  const scheduler = createScheduler({ cpu: 100 }, undefined, (_, free) => remaining.push(free.cpu));
  scheduler.setLimit("cpu", 10);
  scheduler.setLimit("cpu", 10);
  scheduler.setLimit("cpu", 100);
  assert.deepEqual(remaining, [10, 100], "同一轮连续调额保留短暂低水位，同值写入不重复提醒");

  let saved: { calls: Json; scheduler: unknown } | undefined;
  const runtime = createRuntime(new Map([["use", {
    version: "1", uses: { cpu: 60 },
    plugin: { default(_, ctx) {
      assert(!ctx.setUsage({ cpu: 91 }).ok, "共享有余额，批内上限仍生效");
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
}

const timeout = setTimeout(() => assert.fail("调度验收超时，检查等待、调额和实际结算"), 5000);
try {
  await availability();
  await batches();
  await nested();
} finally {
  clearTimeout(timeout);
}
