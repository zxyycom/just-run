import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createEvents } from "../../plugins/events/index.ts";
import { after, scheduleTime } from "../../plugins/time/index.ts";

const key = { source: "balance", object: "account" };

test("低于阈值仅触发一次，达到复位值后重新计数，退订后不再通知", async t => {
  const outputs: unknown[] = [];
  const app = createEvents(error => { throw error; });
  t.after(() => app.close());
  const id = app.subscribe("warn", { ...key, below: 20, reset: 30 }, record => { outputs.push(record.value); });
  const values = [20, 19, 18, 29, 12, 30, 20, 17, 16];
  for (const [i, value] of values.entries()) await app.observe(key.source, key.object, i, value);
  assert.deepEqual(outputs, [19, 17]);
  assert(app.unsubscribe(id));
  await app.observe(key.source, key.object, 10, 30);
  await app.observe(key.source, key.object, 11, 18);
  assert.deepEqual(outputs, [19, 17]);
});

test("事件与观测的序号独立；新增订阅不重放同一事件", async t => {
  const app = createEvents(error => { throw error; });
  t.after(() => app.close());
  const delivered = { observations: 0, A: 0, B: 0 };
  app.subscribe("warn", { ...key, below: 20, reset: 30 }, () => { delivered.observations++; });
  app.subscribe("A", key, () => { delivered.A++; });
  await app.observe(key.source, key.object, 1, 19);
  await app.emit(key.source, key.object, 1);
  assert.deepEqual(delivered, { observations: 1, A: 1, B: 0 });
  app.subscribe("B", key, () => { delivered.B++; });
  await app.emit(key.source, key.object, 1);
  assert.deepEqual(delivered, { observations: 1, A: 1, B: 0 });
  await app.emit(key.source, key.object, 2);
  assert.deepEqual(delivered, { observations: 1, A: 2, B: 1 });
});

test("计时策略按本轮时刻延后唤醒，返回 null 后停止", async t => {
  const times: [number, number][] = [];
  const errors: unknown[] = [];
  let now = 0;
  const queue = new Map<() => void, number>();
  const stop = scheduleTime({ at: 10, policy: true }, async ({ at }) => {
    times.push([now, at]);
    return after({ at, delay: times.length === 1 ? 25 : null });
  }, error => errors.push(error), {
    now: () => now,
    schedule(at, wake) { queue.set(wake, at); return () => queue.delete(wake); },
  });
  t.after(stop);
  // 首轮晚醒 2 ms，下一轮仍从原定的 10 ms 起算，不能随实际唤醒时刻漂移。
  for (now of [9, 12, 34, 35, 90]) {
    for (const [wake, at] of queue) if (at <= now) { queue.delete(wake); wake(); }
    await setImmediate();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(times, [[12, 10], [35, 35]]);
  assert.equal(queue.size, 0);
});
