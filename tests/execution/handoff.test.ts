import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createMemoryData } from "../../packages/runtime/data.ts";
import { createHandoff, type Delivery, type HandoffSource } from "../../packages/runtime/handoff.ts";
import { createRuntime, type Json } from "../../packages/runtime/runtime.ts";
import { object } from "../../packages/runtime/core/model.ts";

function version(result: Json) {
  assert(object(result) && typeof result.object === "string" && typeof result.revision === "number");
  return { object: result.object, revision: result.revision };
}

const table = { a: { n: 1 }, b: { n: 2 } };
const scope = "display";
const request = { scope, accept: ["value", "borrow", "delta"] } as const;
const changes = { ...request, consistency: "changes", resync: true } as const;
const schema = {
  type: "object", required: ["a", "b"],
  additionalProperties: { type: "object", required: ["n"], properties: { n: { type: "integer" } } },
};
const rows = ({ get }: Delivery) => [get("a", "n"), get("b", "n")];

async function readers(t: TestContext) {
  const store = createMemoryData();
  const admin = createRuntime({ plugins: store.bind(["create", "update", "dispose", "describe"]).plugins });
  t.after(async () => {
    try {
      await admin.close();
    } finally {
      store.close();
    }
  });
  const start = version(await admin.call("create", { value: table }));
  const binding = store.bind(["read", "describe", "acquire", "release"]);
  const other = store.bind(["read", "describe", "acquire", "release"]);
  const source: HandoffSource = { ...binding, scope, offer: ["borrow", "value", "delta"] };
  return { admin, binding, other, source, start };
}

test("交接协商拒绝越权、与复制或校验冲突的借用、不完整增量能力和跨绑定配对", async (t) => {
  const { source, binding, other } = await readers(t);
  assert.throws(() => createHandoff(source, { ...request, scope: "other" }), /范围/);
  assert.throws(() => createHandoff(source, { ...request, isolation: "copy", require: "borrow" }), /副本/);
  assert.throws(() => createHandoff(source, { ...request, require: "borrow", schema }), /schema/);
  assert.throws(() => createHandoff(source, { ...changes, accept: ["delta"] }), /双方允许/);
  assert.throws(() => createHandoff({ ...source, offer: ["value"] }, changes), /delta.*未声明/);
  assert.throws(() => createHandoff({ ...source, plugins: { read: binding.plugins.read } }, changes), /describe/);
  assert.throws(() => createHandoff({
    ...source, plugins: { ...binding.plugins, release: other.plugins.release },
  }, { ...request, require: "borrow" }), /同一绑定/);
});

test("第三方错误释放也不能延长视图寿命，同时保留消费和释放错误", async () => {
  const start = { object: "fixture", revision: 0 };
  let saved: Delivery["get"] | undefined;
  const duringRelease: unknown[] = [];
  const external = createHandoff({
    scope, offer: ["borrow"], view: () => ({ get: () => 8 }),
    plugins: {
      acquire: { default: () => ({ ...start, lease: "external" }) },
      release: { default() {
        try {
          duringRelease.push(saved?.());
        } catch (error) {
          duringRelease.push(error);
        }
        return false;
      } },
    },
  }, request);
  const consumeFailure = new Error("消费失败");
  const releaseFailure = (e: unknown) => e instanceof Error && !(e instanceof AggregateError) && /交接引用/.test(e.message);
  try {
    await assert.rejects(external.use(({ get }) => { saved = get; assert.equal(get(), 8); }), releaseFailure);
    await assert.rejects(external.use(async ({ get }) => { saved = get; throw consumeFailure; }), (e: unknown) => {
      assert(e instanceof AggregateError);
      assert.equal(e.errors.length, 2);
      assert(e.errors.includes(consumeFailure) && e.errors.some(releaseFailure));
      return true;
    });
  } finally {
    await external.close();
  }
  assert.equal(duringRelease.length, 2);
  for (const error of duringRelease) assert(error instanceof Error && /失效/.test(error.message));
  assert(saved);
  assert.throws(saved, /失效/);
});

test("固定修订借用只在回调内有效；跨绑定视图或回调失败仍要释放", async (t) => {
  const { admin, other, source, start } = await readers(t);
  const fixed = createHandoff(source, { ...request, consistency: "fixed" });
  const foreign = createHandoff({ ...source, view: other.view }, { ...request, require: "borrow" });
  t.after(async () => { await Promise.all([fixed.close(), foreign.close()]); });
  await assert.rejects(fixed.use(rows), /revision/);
  const expired = await fixed.use(data => data.get, start);
  assert.throws(() => expired("a", "n"), /失效/);
  await assert.rejects(foreign.use(rows), /引用/);
  const consumeFailure = new Error("消费失败");
  await assert.rejects(fixed.use(() => { throw consumeFailure; }, start), (e: unknown) => e === consumeFailure);
  const info = await admin.call("describe", {});
  assert(object(info) && info.leases === 0);
});

test("漏报只为允许恢复的读者补一份快照，读取期间到达的新修订留给下一轮", async (t) => {
  const { source, start, binding, admin } = await readers(t);
  let at = start;
  let snapshots = 0;
  let writeDuringRead: number | undefined;
  const measured: HandoffSource = {
    ...source,
    plugins: {
      ...binding.plugins,
      read: { ...binding.plugins.read, async default(input, ctx) {
        snapshots++;
        const result = await binding.plugins.read.default(input, ctx);
        if (writeDuringRead !== undefined) {
          const n = writeDuringRead;
          writeDuringRead = undefined;
          at = version(await admin.call("update", { ...at, patch: { a: { n } } }));
        }
        return result;
      } },
    },
    subscribe(listener) {
      return binding.subscribe(change => {
        if (change?.revision === 2) return; // 漏掉 b，下一条只改 a
        return listener(change);
      });
    },
  };
  const value = createHandoff(source, { ...request, schema });
  const fixed = createHandoff(source, { ...request, consistency: "fixed" });
  const delta = createHandoff(measured, { ...changes, schema });
  const strict = createHandoff(measured, { ...changes, resync: false });
  assert.deepEqual([value.mode, fixed.mode, delta.mode], ["value", "borrow", "delta"]);
  t.after(async () => {
    await Promise.all([value.close(), fixed.close(), delta.close(), strict.close()]);
  });
  async function round(expected: number[], update: string) {
    const target = at;
    for (const path of [value, fixed, delta]) {
      const observed = await path.use(data => {
        assert.deepEqual([data.mode, data.object, data.revision], [path.mode, target.object, target.revision]);
        if (data.mode === "delta") assert.equal(data.update, update);
        const result = rows(data);
        if (data.mode === "value" && object(data.value)) data.value.a = null;
        return result;
      }, target);
      assert.deepEqual(observed, expected, path.reason);
    }
  }

  await round([1, 2], "initial");
  const stale = { ...start, lease: "released" };
  await assert.rejects(value.use(rows, stale), /引用/);
  await fixed.use(async data => {
    await assert.rejects(fixed.use(rows, at), /尚未结束/);
    // 严格读者的首份快照已取得但还没交付，下一修订已经发布。
    writeDuringRead = 3;
    assert.deepEqual(await strict.use(rows, start), [1, 2]);
    assert.deepEqual(rows(data), [1, 2]); // 写入后仍持有原修订
  }, at);
  await round([3, 2], "patch");
  assert.deepEqual(await strict.use(rows, at), [3, 2]);
  for (const path of [value, fixed, delta]) await assert.rejects(path.use(rows, start), /过期/);
  at = version(await admin.call("update", { ...at, patch: { b: { n: 4 } } }));
  // 补读修订 2 期间收到 3：本轮仍交付 2，下一轮不得再次读取整表。
  writeDuringRead = 5;
  await round([3, 4], "resync");
  await round([5, 4], "patch");
  await assert.rejects(strict.use(rows), /缺口/);
  assert.equal(snapshots, 3); // 两份初始表，只有允许恢复的一方补了一份
  await admin.call("dispose", at);
  await admin.call("create", { value: table });
  await assert.rejects(delta.use(rows), /更换/);
  binding.close();
  await assert.rejects(delta.use(rows), /关闭/);
});

test("通知入队后不能改写；非法增量不交付、不补读，合法更新可继续应用", async (t) => {
  const { source, binding, admin, start } = await readers(t);
  let retained: Json | undefined;
  let snapshots = 0;
  const measured: HandoffSource = {
    ...source,
    plugins: {
      ...binding.plugins,
      read: { ...binding.plugins.read, default(input, ctx) {
        snapshots++;
        return binding.plugins.read.default(input, ctx);
      } },
    },
    subscribe(listener) {
      return binding.subscribe(change => {
        retained = change?.patch?.a;
        return listener(change);
      });
    },
  };
  const value = createHandoff(source, { ...request, schema });
  const delta = createHandoff(measured, { ...changes, schema });
  t.after(async () => { await Promise.all([value.close(), delta.close()]); });
  assert.deepEqual(await delta.use(rows), [1, 2]);
  let at = start;
  at = version(await admin.call("update", { ...at, patch: { a: { n: "bad" } } }));
  assert(object(retained));
  retained.n = 6; // 校验前改写通知也不能把已收到的非法值换成合法值。
  let invalidDeliveries = 0;
  for (const path of [value, delta]) await assert.rejects(path.use(() => { invalidDeliveries++; }), /schema/);
  assert.equal(invalidDeliveries, 0);
  at = version(await admin.call("update", { ...at, patch: { a: { n: 6 } } }));
  assert.deepEqual(await delta.use(data => [data.mode === "delta" && data.update, ...rows(data)], at), ["patch", 6, 2]);
  assert(object(retained));
  retained.n = "bad";
  assert.deepEqual(await delta.use(data => [data.mode === "delta" && data.update, ...rows(data)]), ["unchanged", 6, 2]);
  assert.equal(snapshots, 1);
});
