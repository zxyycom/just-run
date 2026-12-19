// node workflows/handoff.ts：合成数据，三个真实的同进程读取绑定。
import assert from "node:assert/strict";
import { createMemoryData } from "../packages/runtime/data.ts";
import { createHandoff, type Delivery, type HandoffSource } from "../packages/runtime/handoff.ts";
import { createRuntime, type Json } from "../packages/runtime/runtime.ts";
import { object } from "../src/model.ts";

function version(result: Json) {
  assert(object(result) && typeof result.object === "string" && typeof result.revision === "number");
  return { object: result.object, revision: result.revision };
}

const store = createMemoryData();
const admin = createRuntime({ plugins: store.bind(["create", "update", "dispose", "describe"]).plugins });
const table = { a: { n: 1 }, b: { n: 2 } };
const start = version(await admin.call("create", { value: table }));
let at = start;
const scope = "display";
const binding = store.bind(["read", "describe", "acquire", "release"]);
const other = store.bind(["read", "describe", "acquire", "release"]);
const source: HandoffSource = { ...binding, scope, offer: ["borrow", "value", "delta"] };
const request = { scope, accept: ["value", "borrow", "delta"] } as const;
const changes = { ...request, consistency: "changes", resync: true } as const;
const schema = {
  type: "object", required: ["a", "b"],
  additionalProperties: { type: "object", required: ["n"], properties: { n: { type: "integer" } } },
};

assert.throws(() => createHandoff(source, { ...request, scope: "other" }), /范围/);
assert.throws(() => createHandoff(source, { ...request, isolation: "copy", require: "borrow" }), /副本/);
assert.throws(() => createHandoff(source, { ...request, require: "borrow", schema }), /schema/);
assert.throws(() => createHandoff(source, { ...changes, accept: ["delta"] }), /双方允许/);
assert.throws(() => createHandoff({ ...source, offer: ["value"] }, changes), /delta.*未声明/);
assert.throws(() => createHandoff({ ...source, plugins: { read: binding.plugins.read } }, changes), /describe/);
assert.throws(() => createHandoff({
  ...source, plugins: { ...binding.plugins, release: other.plugins.release },
}, { ...request, require: "borrow" }), /同一绑定/);

// 普通第三方动作没有配对标记。即使其视图永不失效、释放失败，也只能在回调内读取。
let saved: Delivery["get"] | undefined;
const external = createHandoff({
  scope, offer: ["borrow"], view: () => ({ get: () => 8 }),
  plugins: {
    acquire: { default: () => ({ ...start, lease: "external" }) },
    release: { default() {
      assert.throws(() => saved!(), /失效/);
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
assert.throws(() => saved!(), /失效/);

// 在动作边界数完整读取，不把消费方为核对结果而读遍每行算作发现变化的开销。
let snapshots = 0, delivered = 0;
let retained: Json | undefined;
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
      if (change?.patch) delivered += Object.keys(change.patch).length;
      retained = change?.patch?.a;
      return listener(change);
    });
  },
};
const value = createHandoff(source, { ...request, schema });
const fixed = createHandoff(source, { ...request, consistency: "fixed" });
const delta = createHandoff(measured, { ...changes, schema });
const strict = createHandoff(measured, { ...changes, resync: false });
assert.deepEqual([value.mode, fixed.mode, delta.mode], ["value", "borrow", "delta"]);
const rows = ({ get }: Delivery) => [get("a", "n"), get("b", "n")];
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
await assert.rejects(fixed.use(rows), /revision/);
const stale = { ...start, lease: "released" };
await assert.rejects(value.use(rows, stale), /引用/);
const expired = await fixed.use(data => data.get, at);
assert.throws(() => expired("a", "n"), /失效/);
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
await strict.close();
assert.equal(snapshots, 3); // 两份初始表，只有允许恢复的一方补了一份
console.log({ snapshots, delivered });

const foreign = createHandoff({ ...source, view: other.view }, { ...request, require: "borrow" });
await assert.rejects(foreign.use(rows), /引用/);
await assert.rejects(fixed.use(() => { throw consumeFailure; }, at), (e: unknown) => e === consumeFailure);
const info = await admin.call("describe", {});
assert(object(info) && info.leases === 0);

// 提供方接受，但不符合消费方的约束。不能当作缺口再读，也不能交给业务函数。
at = version(await admin.call("update", { ...at, patch: { a: { n: "bad" } } }));
assert(object(retained));
retained.n = 6; // 校验前改写通知也不能把已收到的非法值换成合法值。
let invalidDeliveries = 0;
for (const path of [value, delta]) await assert.rejects(path.use(() => { invalidDeliveries++; }), /schema/);
assert.equal(invalidDeliveries, 0);
at = version(await admin.call("update", { ...at, patch: { a: { n: 6 } } }));
await round([6, 4], "patch");
assert(object(retained));
retained.n = "bad";
await round([6, 4], "unchanged");
assert.equal(snapshots, 3);
await admin.call("dispose", at);
await admin.call("create", { value: table });
await assert.rejects(delta.use(rows), /更换/);
binding.close();
await assert.rejects(delta.use(rows), /关闭/);
await Promise.all([foreign.close(), fixed.close(), value.close(), delta.close(), admin.close()]);
other.close();
store.close();
