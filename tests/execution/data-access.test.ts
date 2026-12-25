import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryData, dataPlugins } from "../../packages/runtime/data.ts";
import { createRuntime, type Action, type Json } from "../../packages/runtime/runtime.ts";
import { asJson } from "../../packages/runtime/core/bindings.ts";
import { object } from "../../packages/runtime/core/model.ts";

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

async function openTable(t: TestContext) {
  const store = createMemoryData({ schema });
  const manager = store.bind(["create", "dispose", "describe"]);
  const producer = store.bind(["write", "update"]);
  const admin = createRuntime({ plugins: manager.plugins });
  const writer = createRuntime({ plugins: producer.plugins });
  const a = store.bind(["read", "acquire", "release"]);
  const b = store.bind(["read", "acquire", "release"]);
  const left = createRuntime({ plugins: { ...a.plugins, leak: input => a.view(input) } });
  const right = createRuntime({ plugins: b.plugins });
  t.after(async () => {
    try {
      await Promise.all([admin.close(), writer.close(), left.close(), right.close()]);
    } finally {
      store.close();
    }
  });
  const initial = fields(await admin.call("create", { value: table }));
  async function retained(leases: number, revisions: number) {
    const summary = fields(await admin.call("describe", {}));
    assert.deepEqual([summary.leases, summary.revisions], [leases, revisions]);
  }
  return { store, admin, producer, writer, a, b, left, right, initial, retained };
}

test("统计动作只依赖 read，可替换固定样本和内存表；绑定不能获得未授予的能力", async (t) => {
  const archive = {
    read: () => ({ object: "fixture", revision: 1, value: table }),
    describe: () => ({
      operations: ["read", "describe"], lifetime: "persistent", schema, current: { object: "fixture", revision: 1 },
    }),
  };
  assert.throws(() => dataPlugins(archive, ["read", "write"]), /write/);
  assert.throws(() => createMemoryData({ schema: { type: "invalid" } }), /Schema/);
  const { a, admin, producer, initial, left } = await openTable(t);
  assert.equal(initial.revision, 0);
  const info = fields(await admin.call("describe", {}));
  assert(Array.isArray(info.operations));
  assert.deepEqual(new Set(info.operations), new Set(["create", "dispose", "describe"]));
  assert.partialDeepStrictEqual(info, { schema, lifetime: "instance", current: initial, leases: 0, revisions: 1 });
  for (const plugins of [{ read: a.plugins.read }, dataPlugins(archive, ["read"])]) {
    const jr = createRuntime({ plugins: { ...plugins, total } });
    t.after(() => jr.close());
    assert.equal(await jr.call("total", { from: { $read: {} } }), 8);
  }
  const fixed = createRuntime({ plugins: dataPlugins(archive, ["read", "describe"]) });
  t.after(() => fixed.close());
  assert.equal(fields(await fixed.call("describe", {})).lifetime, "persistent");
  await assert.rejects(left.call("dispose", initial), /dispose/);
  assert.throws(() => producer.subscribe(() => {}), /read/);
});

test("已取得但未交付的借用在父调用取消时释放；显式释放与关闭都撤销清理监听", async (t) => {
  const { store, a, retained } = await openTable(t);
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
    async cleanup(_, ctx) {
      const temp = store.bind(["acquire", "release"]);
      const count = () => getEventListeners(ctx.discardSignal ?? ctx.signal, "abort").length;
      const before = count();
      const borrow = async () => asJson(await temp.plugins.acquire.default({}, ctx), "借用");
      assert.equal(await temp.plugins.release.default(await borrow(), ctx), true);
      assert.equal(count(), before);
      await borrow();
      temp.close();
      assert.equal(count(), before);
      return true;
    },
  } });
  t.after(() => left.close());
  await assert.rejects(left.call("interrupted", {}, { signal: cancel.signal }), { status: "cancelled" });
  await assert.rejects(left.call("parent", { source: { $acquire: {} } }, { signal: nestedCancel.signal }),
    { status: "cancelled" });
  await left.call("cleanup", {});
  await retained(0, 1);
});

test("引用按绑定、租约和修订隔离；同表借用独立释放，读取副本不影响原表", async (t) => {
  const { initial, left, right, a, b, retained } = await openTable(t);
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
  assert.equal(await right.call("release", other), true);
  assert.equal(await left.call("release", ref), true);
  await retained(0, 1);
});

test("校验失败不发通知；替换只发版本，局部更新携带对应补丁，销毁发送空通知", async (t) => {
  const { admin, initial, writer, right, a } = await openTable(t);
  const seen: Json[] = [];
  a.subscribe(notice => { seen.push(notice); });
  await assert.rejects(writer.call("write", { ...initial, value: { rows: [{ n: "x" }] } }), /schema/);
  const one = { object: initial.object, revision: 1 };
  assert.deepEqual(await writer.call("write", { ...initial, value: { rows: [{ n: 13 }] } }), one);
  await assert.rejects(right.call("acquire", initial), /过期/);
  await assert.rejects(writer.call("update", { ...one, patch: { title: false } }), /schema/);
  assert.deepEqual(seen, [one]);
  const patch = { title: "final" };
  const latest = { object: initial.object, revision: 2 };
  assert.deepEqual(await writer.call("update", { ...one, patch }), latest);
  assert.deepEqual(await right.call("read", {}), { ...latest, value: { rows: [{ n: 13 }], title: "final" } });
  assert.deepEqual(await admin.call("dispose", initial), { status: "conflict", current: latest });
  assert.deepEqual(await admin.call("dispose", latest), { status: "disposed" });
  assert.deepEqual(seen, [one, { ...latest, patch }, null]);
  await assert.rejects(admin.call("create", { value: {} }), /schema/);
  assert.equal(fields(await admin.call("describe", {})).current, null);
});

test("生产者退出和对象销毁不影响在借版本，关闭绑定或释放后才失效", async (t) => {
  const { admin, writer, producer, a, b, left, right, initial, retained } = await openTable(t);
  const view = a.view(await left.call("acquire", initial));
  const latest = fields(await writer.call("write", { ...initial, value: { rows: [{ n: 13 }] } }));
  await writer.close();
  producer.close();
  assert.equal(Number(view.get("rows", 0, "n")) + Number(view.get("rows", 1, "n")), 8);
  const fresh = await right.call("acquire", latest);
  const active = b.view(fresh);
  await retained(2, 2);
  await left.close();
  a.close();
  assert.throws(() => view.get("rows", 0, "n"), /失效/);
  await retained(1, 1);
  assert.deepEqual(await admin.call("dispose", latest), { status: "disposed" });
  await assert.rejects(right.call("acquire", {}), /销毁/);
  assert.equal(active.get("rows", 0, "n"), 13);
  await retained(1, 1);
  assert.equal(await right.call("release", fresh), true);
  assert.throws(() => active.get("rows", 0, "n"), /失效/);
  await retained(0, 0);
});

test("销毁后重建对象或重启提供方，旧版本和旧借用都不能转指新数据", async (t) => {
  const { store, admin, right, b, initial } = await openTable(t);
  await admin.call("dispose", initial);
  const replacement = fields(await admin.call("create", { value: table }));
  assert.notEqual(replacement.object, initial.object);
  await assert.rejects(right.call("acquire", initial), /过期/);
  const live = await right.call("acquire", {});
  const stale = b.view(live);
  store.close();
  assert.throws(() => stale.get("rows", 0, "n"), /失效/);
  await assert.rejects(right.call("read", {}), /关闭/);
  const rebuilt = createMemoryData();
  const reopened = rebuilt.bind(["create", "acquire", "release"]);
  const restart = createRuntime({ plugins: reopened.plugins });
  t.after(async () => {
    try {
      await restart.close();
    } finally {
      rebuilt.close();
    }
  });
  await restart.call("create", { value: table });
  await restart.call("acquire", {});
  await assert.rejects(restart.call("acquire", replacement), /过期/);
  assert.throws(() => reopened.view(live), /引用/);
});

for (const mode of ["direct", "shared", "separate"]) {
  test("并发写入只发布一份修订，失败方重读再提交：" + mode, async t => {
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
    t.after(async () => {
      try {
        await Promise.all([x.close(), shared ? undefined : y.close()]);
      } finally {
        data.close();
      }
    });
    const base = fields(await x.call("create", { value: 0 }));
    if (shared) {
      // 从提供方已取得借用开始，与返回结果竞争；不假定调度器经过几轮微任务。
      const late = new AbortController();
      const pending = x.call("acquire", {}, { signal: late.signal });
      await Promise.race([acquired.promise, pending]);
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
    const failed = fields(results[0]).status === "conflict" ? { jr: x, action: "first" } : { jr: y, action: "second" };
    const final = { ...base, revision: 2 };
    assert.deepEqual(await failed.jr.call(failed.action, await increment(failed.jr)), final);
    assert.deepEqual(notices, [winner, final]);
    assert.deepEqual(await x.call("read", {}), { ...final, value: 2 });
  });
}
