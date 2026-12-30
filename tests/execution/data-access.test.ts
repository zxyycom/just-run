import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createMemoryData } from "../../plugins/runtime/data.ts";
import { createRuntime, type Json } from "../../plugins/runtime/runtime.ts";
import { object } from "../../plugins/contracts/model.ts";

async function openTable(t: TestContext) {
  const store = createMemoryData({ schema: {
    type: "object", required: ["n"], properties: { n: { type: "integer" } },
  } });
  const owner = store.bind(["create", "write", "update", "dispose", "describe", "acquire", "release"]);
  const reader = store.bind(["read", "acquire", "release"]);
  const admin = createRuntime({ plugins: owner.plugins });
  const client = createRuntime({ plugins: reader.plugins });
  t.after(async () => {
    try {
      await Promise.all([admin.close(), client.close()]);
    } finally {
      store.close();
    }
  });
  const initial = await admin.call("create", { value: { n: 1 } });
  assert(object(initial));
  return { admin, client, reader, owner, initial };
}

test("读者不能销毁对象；同表的其他绑定不能使用或释放它的借用", async t => {
  const { admin, client, reader, owner, initial } = await openTable(t);
  await assert.rejects(client.call("dispose", initial), /dispose.*未绑定/);
  assert.throws(() => owner.subscribe(() => assert.fail()), /read/);
  const ref = await client.call("acquire", initial);
  const extra = await client.call("acquire", initial);
  assert.throws(() => owner.view(ref), /引用/);
  assert.equal(await admin.call("release", ref), false);
  assert.equal(await client.call("release", extra), true);
  const copy = await client.call("read", {});
  assert(object(copy) && object(copy.value));
  copy.value.n = 9;
  const view = reader.view(ref);
  assert.throws(() => view.get(), /标量/);
  assert.equal(view.get("n"), 1);
  assert.equal(await client.call("release", ref), true);
  assert.throws(() => view.get("n"), /失效/);
});

test("替换和销毁不改变借用的修订，重建的第零版不能冒充原对象", async t => {
  const { admin, client, reader, initial } = await openTable(t);
  const old = reader.view(await client.call("acquire", initial));
  const next = await admin.call("write", { ...initial, value: { n: 2 } });
  await assert.rejects(client.call("acquire", initial), /过期/);
  assert.deepEqual(await admin.call("dispose", initial), { status: "conflict", current: next });
  assert.deepEqual(await admin.call("dispose", next), { status: "disposed" });
  await assert.rejects(client.call("read", {}), /销毁/);
  await admin.call("create", { value: { n: 3 } });
  await assert.rejects(client.call("acquire", initial), /过期/);
  assert.equal(old.get("n"), 1);
  reader.close();
  assert.throws(() => old.get("n"), /失效/);
  assert.partialDeepStrictEqual(await admin.call("describe", {}), { leases: 0, revisions: 1 });
});

test("无效更新不发布；同一修订并发写入只有一个胜者，其值与唯一通知一致", async t => {
  const { admin, client, reader, initial } = await openTable(t);
  const seen: Json[] = [];
  reader.subscribe(change => { seen.push(change); });
  await assert.rejects(admin.call("update", { ...initial, patch: { n: "bad" } }), /schema/);
  assert.deepEqual(seen, []);
  const results = await Promise.all([2, 3].map(n => admin.call("write", { ...initial, value: { n } })));
  const winner = { object: initial.object, revision: 1 };
  assert.deepEqual(new Set(results), new Set([winner, { status: "conflict", current: winner }]));
  assert.deepEqual(seen, [winner]);
  const n = object(results[0]) && results[0].status === "conflict" ? 3 : 2;
  assert.deepEqual(await client.call("read", {}), { ...winner, value: { n } });
});

test("子调用已取得借用但父动作取消，不能留下未交付的租约", async t => {
  const store = createMemoryData();
  const stop = new AbortController();
  const binding = store.bind(["create", "describe", "acquire", "release"]);
  const jr = createRuntime({ plugins: {
    ...binding.plugins,
    parent: {
      slots: ["/source"],
      async default(input, ctx) {
        assert(object(input));
        const ref = await ctx.call(input.source);
        assert.equal(binding.view(ref).get(), 1);
        stop.abort();
        return ref;
      },
    },
  } });
  t.after(async () => {
    try {
      await jr.close();
    } finally {
      store.close();
    }
  });
  await jr.call("create", { value: 1 });
  await assert.rejects(jr.call("parent", { source: { $acquire: {} } }, { signal: stop.signal }),
    { status: "cancelled", stage: "execute" });
  assert.partialDeepStrictEqual(await jr.call("describe", {}), { leases: 0 });
});
