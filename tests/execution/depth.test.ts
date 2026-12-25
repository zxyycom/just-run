import assert from "node:assert/strict";
import { test } from "node:test";
import { createDepthGuard, createRuntime, type Json } from "../../packages/runtime/runtime.ts";
import { object } from "../../packages/runtime/core/model.ts";

test("独立保护器按异步分支计层，越界前拒绝，异常后还原", async () => {
  for (const limit of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createDepthGuard(limit), /maxDepth/);
  }
  const guard = createDepthGuard(2);
  const other = createDepthGuard(1);
  let overflow = 0;
  await guard(async () => {
    const branch = () => guard(async () => {
      await Promise.resolve();
      assert.throws(() => guard(() => overflow++), /嵌套深度 2/);
      return other(() => 5);
    });
    assert.deepEqual(await Promise.all([branch(), branch()]), [5, 5]);
    assert.equal(overflow, 0);
    const failure = new Error("停止");
    assert.throws(() => guard(() => { throw failure; }), error => error === failure);
    await assert.rejects(guard(async () => { throw failure; }), error => error === failure);
    assert.equal(guard(() => 42), 42);
  });
  assert.equal(guard(() => guard(() => "ok")), "ok");
});

test("重复动作、求键取值和回调共用 64 层；第 65 层在求键和执行前拒绝", async t => {
  const log: string[] = [];
  const jr = createRuntime({ plugins: {
    walk(input): Promise<Json> {
      assert(typeof input === "number");
      if (input > 1) return jr.call("walk", input - 1);
      return jr.call("take", { value: { $read: 7 }, via: { $send: {} } });
    },
    take: {
      slots: ["/value"], callbacks: { "/via": { schema: { type: "integer" } } },
      key(input, ctx) {
        assert(object(input));
        log.push("key");
        return ctx.get(input.value);
      },
      async default(input, ctx) {
        assert(object(input));
        log.push("take");
        return ctx.call(input.via, await ctx.get(input.value));
      },
    },
    read: { readOnly: true, default(input) { log.push("read"); return input; } },
    send(input) { log.push("send"); return input; },
  } });
  t.after(() => jr.close());
  // walk 先占满 64 层，take 连求键都不能进入。少一层时，take 求键中的 read 越界。
  await assert.rejects(jr.call("walk", 64), /嵌套深度 64/);
  assert.deepEqual(log, []);
  await assert.rejects(jr.call("walk", 63), /嵌套深度 64/);
  assert.deepEqual(log, ["key"]);
  log.length = 0;
  assert.equal(await jr.call("walk", 62), 7);
  assert.deepEqual(log, ["key", "read", "take", "send"]);
});

test("外部取消不重置调度动作的深度", { timeout: 5000 }, async t => {
  const stop = new AbortController();
  const entered = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<PromiseSettledResult<Json>>();
  let starts = 0;
  const other = createRuntime({ plugins: { probe() { return ++starts; } } });
  const jr = createRuntime({ limits: { cpu: 1 }, plugins: {
    walk(input): Promise<Json> {
      assert(typeof input === "number");
      return input > 2 ? jr.call("walk", input - 1) : jr.call("leaf", null, { signal: stop.signal });
    },
    leaf: {
      uses: { cpu: 1 },
      async default(_, ctx) {
        await ctx.save("ticket");
        const done = Promise.withResolvers<void>();
        ctx.signal.addEventListener("abort", () => done.resolve(), { once: true });
        entered.resolve();
        await done.promise;
        return null;
      },
      async cancel() {
        const [outcome] = await Promise.allSettled([other.call("probe", null)]);
        cancelled.resolve(outcome);
      },
    },
  } });
  t.after(async () => {
    stop.abort();
    await jr.close();
    await other.close();
  });
  const job = assert.rejects(jr.call("walk", 64), /已取消/);
  await entered.promise;
  stop.abort();
  const outcome = await cancelled.promise;
  await job;
  assert.equal(outcome.status, "rejected");
  assert.match(String(outcome.reason), /嵌套深度 64/);
  assert.equal(starts, 0);
  assert.equal(await other.call("probe", null), 1);
});
