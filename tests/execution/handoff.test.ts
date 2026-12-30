import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createMemoryData } from "../../plugins/runtime/data.ts";
import { createHandoff, type Delivery, type HandoffSource } from "../../plugins/runtime/handoff.ts";
import { createRuntime, type Json } from "../../plugins/runtime/runtime.ts";
import { object } from "../../plugins/contracts/model.ts";

function version(result: Json) {
  assert(object(result) && typeof result.object === "string" && typeof result.revision === "number");
  return { object: result.object, revision: result.revision };
}

const scope = "display";
const request = { scope, accept: ["value", "borrow", "delta"] } as const;
const changes = { ...request, consistency: "changes", resync: true } as const;
const schema = { type: "object", additionalProperties: { type: "integer" } };
const rows = (data: Delivery) => [data.get("a"), data.get("b")];

async function readers(t: TestContext) {
  const store = createMemoryData();
  const admin = createRuntime({ plugins: store.bind(["create", "update", "dispose", "describe"]).plugins });
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => store.close());
  cleanup.defer(() => admin.close());
  const start = version(await admin.call("create", { value: { a: 1, b: 2 } }));
  const binding = store.bind(["read", "describe", "acquire", "release"]);
  const source: HandoffSource = { ...binding, scope, offer: ["borrow", "value", "delta"] };
  return { admin, binding, source, start, cleanup, store };
}

test("交接拒绝跨范围、跨绑定借用和未获双方许可的补读", async t => {
  const { source, binding, store } = await readers(t);
  assert.throws(() => createHandoff(source, { ...request, scope: "other" }), /范围/);
  assert.throws(() => createHandoff(source, { ...request, require: "borrow", schema }), /schema/);
  assert.throws(() => createHandoff(source, { ...changes, accept: ["delta"] }), /双方允许/);
  const other = store.bind(["acquire", "release"]);
  assert.throws(() => createHandoff({
    ...source, plugins: { ...binding.plugins, release: other.plugins.release },
  }, { ...request, require: "borrow" }), /同一绑定/);
});

test("固定修订的视图仅在回调内有效，消费失败也要释放借用", async t => {
  const { admin, source, start, cleanup } = await readers(t);
  const fixed = createHandoff(source, { ...request, consistency: "fixed" });
  cleanup.defer(() => fixed.close());
  assert.equal(fixed.mode, "borrow");
  await assert.rejects(fixed.use(rows, { ...start, revision: 1 }), /过期/);
  const expired = await fixed.use(data => {
    assert.equal(data.get("a"), 1);
    return data.get;
  }, start);
  assert.throws(() => expired("a"), /失效/);
  const failure = new Error("消费失败");
  await assert.rejects(fixed.use(() => { throw failure; }, start), error => error === failure);
  assert.partialDeepStrictEqual(await admin.call("describe", {}), { leases: 0 });
});

test("漏报只为允许恢复的读者补一份快照，补读期间的变化留给下一轮", async t => {
  const { source, start, binding, admin, cleanup } = await readers(t);
  let snapshots = 0;
  let at = start;
  let writeDuringRead = false;
  const measured: HandoffSource = {
    ...source,
    plugins: {
      ...binding.plugins,
      read: { ...binding.plugins.read, async default(input, ctx) {
        snapshots++;
        const result = await binding.plugins.read.default(input, ctx);
        if (writeDuringRead) {
          writeDuringRead = false;
          at = version(await admin.call("update", { ...at, patch: { a: 5 } }));
        }
        return result;
      } },
    },
    subscribe(listener) {
      return binding.subscribe(change => {
        if (change?.revision !== 1) return listener(change); // 漏掉 b，下一条只改 a。
      });
    },
  };
  const delta = createHandoff(measured, changes);
  cleanup.defer(() => delta.close());
  const strict = createHandoff(measured, { ...changes, resync: false });
  cleanup.defer(() => strict.close());
  const render = (data: Delivery) => [data.mode === "delta" && data.update, ...rows(data)];
  assert.deepEqual(await delta.use(render), ["initial", 1, 2]);
  assert.deepEqual(await strict.use(rows), [1, 2]);

  at = version(await admin.call("update", { ...at, patch: { b: 4 } }));
  writeDuringRead = true;
  assert.deepEqual(await delta.use(render, at), ["resync", 1, 4]);
  assert.deepEqual(await delta.use(render, at), ["patch", 5, 4]);
  await assert.rejects(strict.use(rows), /缺口/);
  assert.equal(snapshots, 3);
  await admin.call("dispose", at);
  await admin.call("create", { value: { a: 7, b: 8 } });
  await assert.rejects(delta.use(rows), /更换/);
});

test("非法增量不能交给读者；修复后的补丁能继续应用", async t => {
  const { source, admin, start, cleanup } = await readers(t);
  const delta = createHandoff(source, { ...changes, schema });
  cleanup.defer(() => delta.close());
  assert.deepEqual(await delta.use(rows), [1, 2]);
  const next = version(await admin.call("update", { ...start, patch: { a: "bad" } }));
  let delivered = 0;
  await assert.rejects(delta.use(() => { delivered++; }), /schema/);
  assert.equal(delivered, 0);
  await admin.call("update", { ...next, patch: { a: 6 } });
  assert.deepEqual(await delta.use(rows), [6, 2]);
});
