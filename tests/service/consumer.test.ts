import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "../../packages/runtime/runtime.ts";

test("同键并发读取合并，成功结果可复用，换轮次重新采样", async () => {
  const release = Promise.withResolvers<void>();
  const both = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  let keys = 0;
  let reads = 0;
  const cache = createRuntime({ plugins: {
    sample: {
      key(input) {
        if (typeof input !== "string") throw new Error("需要轮次和读者");
        if (++keys === 2) both.resolve();
        return input.split(":")[0];
      },
      async default() { const n = ++reads; reading.resolve(); await release.promise; return n; },
    },
  } });
  try {
    // 不同输入返回同一键，不能靠原始参数相等实现复用。
    const samples = [cache.call("sample", "1:A"), cache.call("sample", "1:B")];
    const timeout = Promise.withResolvers<never>();
    using timer = setTimeout(() => timeout.reject(new Error("两位读者未到齐")), 5000);
    await Promise.race([
      Promise.all([both.promise, reading.promise]),
      Promise.race(samples).then(() => assert.fail("放行前采样已返回")),
      timeout.promise,
    ]);
    assert.equal(reads, 1);
    release.resolve();
    assert.deepEqual(await Promise.all(samples), [1, 1]);
    assert.equal(await cache.call("sample", "1:C"), 1);
    assert.equal(await cache.call("sample", "2:A"), 2);
    assert.equal(reads, 2);
  } finally {
    release.resolve();
    await cache.close();
  }
});
