import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createScheduler } from "../../plugins/execution/scheduling/scheduler.ts";

const acquire = (id: string) => ({ id, owner: "worker-" + id, op: "acquire", uses: { gpu: 1 } });

test("外部申请拒绝旧 priority 字段，不占用申请号", () => {
  const scheduler = createScheduler({ gpu: 1 });
  const request = acquire("holder");
  assert.throws(() => scheduler.externalLease({ ...request, priority: 0 }), { statusCode: 400 });
  assert.equal(scheduler.externalLease({ id: request.id, owner: request.owner, op: "query" }).status, "missing");
  assert.equal(scheduler.externalLease(request).status, "granted");
});

test("外部租约跨重启保留暂停，拒绝与排队事实矛盾的共享池状态", async () => {
  const limits = { gpu: 1 };
  const scheduler = createScheduler(limits);
  const holder = acquire("holder"), waiting = acquire("waiting");
  assert.equal(scheduler.externalLease(holder).status, "granted");
  assert.equal(scheduler.externalLease(waiting).status, "queued");
  for (const paused of [false, true]) {
    scheduler.pauseLimit("gpu", paused);
    const snapshot = scheduler.snapshot();
    const restored = createScheduler(limits, snapshot);
    const query = { id: waiting.id, owner: waiting.owner, op: "query" };
    assert.equal(restored.externalLease(query).status, "queued");
    restored.externalLease({ id: holder.id, owner: holder.owner, op: "release" });
    await setImmediate();
    assert.equal(restored.externalLease(query).status, paused ? "queued" : "granted");
    if (paused) {
      restored.pauseLimit("gpu", false);
      await setImmediate();
      assert.equal(restored.externalLease(query).status, "granted");
    }
    assert.equal(restored.usage().gpu, 1);
    assert.equal(restored.externalLease({ ...query, op: "release" }).status, "released");
    assert.equal(restored.usage().gpu, 0);
    assert.throws(() => createScheduler(limits, { ...snapshot, pausedLimits: paused ? [] : ["gpu"] }), /外部额度/);
  }
});
