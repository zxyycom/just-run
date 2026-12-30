import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "../../plugins/runtime/runtime.ts";

test("不同读者按轮次共享在途和成功结果，换轮次才重新采样", async () => {
  const reading = Promise.withResolvers<void>();
  const secondKey = Promise.withResolvers<void>();
  let reads = 0;
  const cache = createRuntime({ plugins: {
    sample: {
      key(input) {
        assert(typeof input === "string");
        if (input === "1:B") secondKey.resolve();
        return input.split(":")[0];
      },
      async default() {
        const n = ++reads;
        reading.resolve();
        await secondKey.promise;
        return n;
      },
    },
  } });
  try {
    // A 已进入采样才请 B 求键；两人输入不同，不能靠相同实参碰巧命中。
    const first = cache.call("sample", "1:A");
    const second = reading.promise.then(() => cache.call("sample", "1:B"));
    using timer = setTimeout(() => secondKey.reject(new Error("第二位读者未求键")), 5000);
    assert.deepEqual(await Promise.all([first, second]), [1, 1]);
    assert.equal(await cache.call("sample", "1:C"), 1);
    assert.equal(await cache.call("sample", "2:A"), 2);
    assert.equal(reads, 2);
  } finally {
    secondKey.resolve();
    await cache.close();
  }
});
