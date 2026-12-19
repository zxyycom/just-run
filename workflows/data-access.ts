// node workflows/data-access.ts：合成表、进程内动作和事件，不打开项目或服务。
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { createMemoryData, dataPlugins } from "../packages/runtime/data.ts";
import { createRuntime, type Action, type Json } from "../packages/runtime/runtime.ts";
import { asJson } from "../src/bindings.ts";
import { object } from "../src/model.ts";

function fields(value: Json) {
  assert(object(value));
  return value;
}

const schema = {
  type: "object", required: ["rows"], additionalProperties: false,
  properties: {
    rows: { type: "array", items: { $ref: "#/$defs/row" } }, title: { type: "string" },
  },
  $defs: { row: { type: "object", required: ["n"], properties: { n: { type: "integer" } } } },
};
const table = { rows: [{ n: 3 }, { n: 5 }] };
const total: Action = {
  readOnly: true, slots: ["/from"],
  async default(input, ctx) {
    const snapshot = fields(await ctx.get(fields(input).from));
    const { rows } = fields(snapshot.value);
    assert(Array.isArray(rows));
    return rows.reduce<number>((sum, row) => sum + Number(fields(row).n), 0);
  },
};

// 统计插件只依赖 read，不关心它来自已装载的固定样本还是可写内存对象。
const archive = {
  read: () => ({ object: "fixture", revision: 1, value: table }),
  describe: () => ({
    operations: ["read", "describe"], lifetime: "persistent", schema, current: { object: "fixture", revision: 1 },
  }),
};
assert.throws(() => dataPlugins(archive, ["read", "write"]), /write/);
assert.throws(() => createMemoryData({ schema: { type: "invalid" } }), /Schema/);
const store = createMemoryData({ schema });
const manager = store.bind(["create", "dispose", "describe"]);
const producer = store.bind(["write", "update"]);
const admin = createRuntime({ plugins: manager.plugins });
const writer = createRuntime({ plugins: producer.plugins });
const observer = store.bind(["read"]);
await assert.rejects(admin.call("create", { value: {} }), /schema/);
const initial = fields(await admin.call("create", { value: table }));
assert.equal(initial.revision, 0);
assert.deepEqual(await admin.call("describe", {}), {
  operations: ["create", "dispose", "describe"], schema, lifetime: "instance", current: initial, leases: 0, revisions: 1,
});
for (const plugins of [observer.plugins, dataPlugins(archive, ["read"])]) {
  const jr = createRuntime({ plugins: { ...plugins, total } });
  assert.equal(await jr.call("total", { from: { $read: {} } }), 8);
  await jr.close();
}
observer.close();
const fixed = createRuntime({ plugins: dataPlugins(archive, ["read", "describe"]) });
assert.equal(fields(await fixed.call("describe", {})).lifetime, "persistent");
await fixed.close();

async function retained(leases: number, revisions: number) {
  const summary = fields(await admin.call("describe", {}));
  assert.deepEqual([summary.leases, summary.revisions], [leases, revisions]);
}

const a = store.bind(["read", "acquire", "release"]);
const b = store.bind(["read", "acquire", "release"]);
const cancel = new AbortController();
const nestedCancel = new AbortController();
const left = createRuntime({ plugins: {
  ...a.plugins,
  parent: {
    slots: ["/source"],
    async default(input, ctx) {
      const ref = await ctx.call(fields(input).source);
      nestedCancel.abort(); // 子调用已成功，父动作还没有交付。
      return ref;
    },
  },
  interrupted(input, ctx) {
    const ref = a.plugins.acquire.default(input, ctx);
    cancel.abort(); // 已取得、尚未交付。
    return ref;
  },
  cleanup(_, ctx) {
    const temp = store.bind(["acquire", "release"]);
    const count = () => getEventListeners(ctx.discardSignal ?? ctx.signal, "abort").length;
    const before = count();
    const borrow = () => asJson(temp.plugins.acquire.default({}, ctx), "借用");
    temp.plugins.release.default(borrow(), ctx);
    assert.equal(count(), before);
    borrow();
    temp.close();
    assert.equal(count(), before);
    return true;
  },
  leak: input => a.view(input),
} });
const right = createRuntime({ plugins: b.plugins });
await assert.rejects(left.call("interrupted", {}, { signal: cancel.signal }), { status: "cancelled" });
await assert.rejects(left.call("parent", { source: { $acquire: {} } }, { signal: nestedCancel.signal }),
  { status: "cancelled" });
await left.call("cleanup", {});
await retained(0, 1);
await assert.rejects(left.call("dispose", initial), /dispose/);
assert.throws(() => producer.subscribe(() => {}), /read/);

const ref = fields(await left.call("acquire", initial));
const extra = await left.call("acquire", {});
const other = await right.call("acquire", {});
const view = a.view(ref);
assert.throws(() => b.view(structuredClone(ref)), /引用/);
assert.throws(() => a.view({ ...ref, revision: 1 }), /引用/);
assert.throws(() => a.view({ ...ref, lease: "1" }), /引用/);
assert.equal(await right.call("release", ref), false);
assert.equal(await left.call("release", extra), true);
assert.equal(await left.call("release", extra), false);
await retained(2, 1);
assert.throws(() => view.get("rows", 0), /标量/);
await assert.rejects(left.call("leak", ref), /JSON/);
const copy = fields(await left.call("read", {}));
fields(copy.value).rows = [];
assert.deepEqual(fields(await right.call("read", {})).value, { rows: [{ n: 3 }, { n: 5 }] });

// 乙漏掉整表替换，不能把后来的局部变化直接贴到旧表上；重新读取后可继续应用增量。
const seen: Json[] = [];
const inbox: Json[] = [];
a.subscribe(notice => { seen.push(notice); });
let local = fields(await right.call("read", {}));
await assert.rejects(writer.call("write", { ...initial, value: { rows: [{ n: "x" }] } }), /schema/);
const one = fields(await writer.call("write", { ...initial, value: { rows: [{ n: 13 }] } }));
await assert.rejects(right.call("acquire", initial), /过期/);
await assert.rejects(writer.call("update", { ...one, patch: { title: false } }), /schema/);
assert.deepEqual(seen, [one]);
b.subscribe(notice => { inbox.push(notice); });
let resyncs = 0;
let latest = one;
for (const title of ["A", "B"]) {
  latest = fields(await writer.call("update", { ...latest, patch: { title } }));
  const delta = fields(inbox.shift()!);
  if (!object(delta.patch) || delta.object !== local.object || delta.revision !== Number(local.revision) + 1) {
    local = fields(await right.call("read", {}));
    resyncs++;
  } else {
    local = { ...local, revision: delta.revision, value: { ...fields(local.value), ...delta.patch } };
  }
  assert.deepEqual(local, { ...latest, value: { rows: [{ n: 13 }], title } });
}
assert.equal(resyncs, 1);
await writer.close();
producer.close();
assert.equal(Number(view.get("rows", 0, "n")) + Number(view.get("rows", 1, "n")), 8);
assert.equal(await right.call("release", other), true);
const fresh = await right.call("acquire", latest);
const active = b.view(fresh);
await retained(2, 2);
await left.close();
a.close();
assert.throws(() => view.get("rows", 0, "n"), /失效/);
await retained(1, 1);
assert.deepEqual(await admin.call("dispose", initial), { status: "conflict", current: latest });
assert.deepEqual(await admin.call("dispose", latest), { status: "disposed" });
assert.deepEqual(inbox, [null]);
assert.equal(seen.length, 3);
await assert.rejects(right.call("acquire", {}), /销毁/);
assert.equal(active.get("rows", 0, "n"), 13);
await retained(1, 1);
assert.equal(await right.call("release", fresh), true);
assert.throws(() => active.get("rows", 0, "n"), /失效/);
await retained(0, 0);

const replacement = fields(await admin.call("create", { value: table }));
assert.notEqual(replacement.object, initial.object);
await assert.rejects(right.call("acquire", initial), /过期/);
const live = await right.call("acquire", {});
const stale = b.view(live);
store.close();
assert.throws(() => stale.get("rows", 0, "n"), /失效/);
await assert.rejects(right.call("read", {}), /关闭/);
await Promise.all([admin.close(), right.close()]);
manager.close();
b.close();
const rebuilt = createMemoryData();
const reopened = rebuilt.bind(["create", "acquire", "release"]);
const restart = createRuntime({ plugins: reopened.plugins });
await restart.call("create", { value: table });
await restart.call("acquire", {});
await assert.rejects(restart.call("acquire", replacement), /过期/);
assert.throws(() => reopened.view(live), /引用/);
await restart.close();
reopened.close();
rebuilt.close();

// 两个写动作都先读到 0。准备期间让出一次事件循环，区分无调度、同池串行和各自限流。
for (const mode of ["direct", "shared", "separate"]) {
  const data = createMemoryData({ schema: { type: "integer" } });
  const reader = data.bind(["create", "read", "acquire", "release", "describe"]);
  const first = data.bind(["write"]);
  const second = data.bind(["write"]);
  const notices: Json[] = [];
  const limits = mode === "direct" ? undefined : { worker: 1 };
  let busy = 0, peak = 0;
  function prepare(write: Action, cancel?: AbortController): Action {
    return {
      ...write, uses: limits,
      async default(input, ctx) {
        peak = Math.max(peak, ++busy);
        if (cancel) queueMicrotask(() => cancel.abort());
        await setImmediate();
        busy--;
        return write.default(input, ctx);
      },
    };
  }
  const shared = mode !== "separate";
  const stop = new AbortController();
  const two = prepare(second.plugins.write);
  const acquired = Promise.withResolvers<void>();
  const x = createRuntime({ limits, plugins: {
    ...reader.plugins,
    acquire: { ...reader.plugins.acquire, uses: limits, default(input, ctx) {
      const ref = reader.plugins.acquire.default(input, ctx);
      acquired.resolve();
      return ref;
    } },
    interrupted: prepare(first.plugins.write, stop), first: prepare(first.plugins.write), ...(shared ? { second: two } : {}),
  } });
  const y = shared ? x : createRuntime({ limits, plugins: { read: reader.plugins.read, second: two } });
  const base = fields(await x.call("create", { value: 0 }));
  if (shared) {
    // 从提供方已取得借用开始，与返回结果竞争；不假定调度器经过几轮微任务。
    const late = new AbortController();
    const pending = x.call("acquire", {}, { signal: late.signal });
    await acquired.promise;
    queueMicrotask(() => late.abort());
    const ref = await pending.then(fields, (error: unknown) => {
      assert(object(error));
      assert.equal(error.status, "cancelled");
      return null;
    });
    if (ref !== null) {
      assert.equal(reader.view(ref).get(), 0);
      assert.equal(await x.call("release", ref), true);
    }
    assert.equal(fields(await x.call("describe", {})).leases, 0);
  }
  reader.subscribe(notice => { notices.push(notice); });
  const increment = async (jr: typeof x) => {
    const prior = fields(await jr.call("read", {}));
    return { ...prior, value: Number(prior.value) + 1 };
  };
  const [p, q] = await Promise.all([increment(x), increment(y)]);
  await assert.rejects(x.call("interrupted", p, { signal: stop.signal }), { status: "cancelled" });
  assert.deepEqual(notices, []);
  assert.deepEqual(await x.call("read", {}), { ...base, value: 0 });
  const results = await Promise.all([x.call("first", p), y.call("second", q)]);
  const winner = { ...base, revision: 1 };
  assert.equal(peak, mode === "shared" ? 1 : 2);
  assert.deepEqual(new Set(results), new Set([winner, { status: "conflict", current: winner }]));
  assert.deepEqual(notices, [winner]);
  assert.deepEqual(await x.call("read", {}), { ...winner, value: 1 });
  await y.call("second", await increment(y));
  const final = fields(await x.call("read", {}));
  assert.deepEqual(final, { ...base, revision: 2, value: 2 });
  await x.close();
  if (!shared) await y.close();
  data.close();
  console.log(mode, { peak, conflicts: results.filter(row => fields(row).status === "conflict").length, final: final.value });
}
