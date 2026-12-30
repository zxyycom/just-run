import assert from "node:assert/strict";
import { test } from "node:test";
import { createDepthGuard, createRuntime, type Json } from "../../plugins/runtime/runtime.ts";
import { object } from "../../plugins/contracts/model.ts";

test("同级异步分支各自计层，不占用另一个保护器的额度", async () => {
  const guard = createDepthGuard(2);
  const other = createDepthGuard(1);
  await guard(async () => {
    const branch = () => guard(async () => {
      await Promise.resolve();
      assert.throws(() => guard(() => assert.fail("进入了第三层")), /嵌套深度 2/);
      return other(() => 5);
    });
    assert.deepEqual(await Promise.all([branch(), branch()]), [5, 5]);
  });
});

test("切换运行时后求键、取值和回调仍共用 64 层；越界不求键也不执行", async t => {
  const log: string[] = [];
  const actions = createRuntime({ plugins: {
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
  t.after(() => actions.close());
  const jr = createRuntime({ plugins: {
    walk(input): Promise<Json> {
      assert(typeof input === "number");
      if (input > 1) return jr.call("walk", input - 1);
      return actions.call("take", { value: { $read: 7 }, via: { $send: {} } });
    },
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
