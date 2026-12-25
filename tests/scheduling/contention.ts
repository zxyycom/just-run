import assert from "node:assert/strict";
import { createRuntime } from "../../packages/runtime/core/runtime.ts";
import { createScheduler } from "../../packages/runtime/scheduling/scheduler.ts";

// 所有任务先遇到同一份在途占用，等每项都已尝试才放行。
export async function contention(count: number, queued: boolean) {
  const queue = createScheduler({ gpu: 1 });
  const held = await queue.hold("initial", { gpu: 1 }, new AbortController().signal);
  let attempts = 0;
  const ready = Promise.withResolvers<void>();
  const entered: string[] = [];
  const grants: string[] = [];
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(input, ctx) {
      const id = String(input);
      entered.push(id);
      if (entered.length === count) ready.resolve();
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
  const jobs = Array.from({ length: count }, (_, i) => ({
    id: String(i), action: "work", input: String(i), sources: {},
  }));
  const before = queue.admissionChecks;
  const work = runtime.run(jobs, "queue", AbortSignal.timeout(10_000));
  try {
    await Promise.race([ready.promise, work]);
    assert.equal(attempts, count);
    if (queued) assert.equal(queue.usageRequests().length, count, "放行前每项都已登记");
  } finally {
    held.release();
  }
  await work;
  assert.equal(grants.length, count);
  assert.deepEqual(new Set(grants), new Set(jobs.map(t => t.id)));
  // wait 只通知重试，不许诺次序；只有排队申请才按实际登记次序交付。
  if (queued) {
    assert.deepEqual(grants, entered);
    assert.equal(queue.usageRequests().filter(r => r.status === "granted").length, count);
  }
  assert.equal(queue.usage().gpu, 0);
  return { count, queued, attempts, grants: grants.length, checksIncludingInitial: queue.admissionChecks - before };
}
