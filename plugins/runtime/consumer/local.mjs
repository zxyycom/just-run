import assert from "node:assert/strict";
import { rename, writeFile } from "node:fs/promises";
import * as runtime from "@just-run/runtime";
import { createDepthGuard, createRuntime } from "@just-run/runtime/runtime";
import { openProject } from "@just-run/runtime/project";

assert.equal(await import("@just-run/runtime/runtime"), runtime);
assert.throws(() => import.meta.resolve("yaml"), { code: "ERR_MODULE_NOT_FOUND" });
assert.throws(() => import.meta.resolve("@just-run/runtime/core/runtime.ts"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });

const guard = createDepthGuard(8);
assert.equal(guard(() => 5), 5);
const result = Promise.resolve("ok");
assert.equal(guard(() => result), result);

let writes = 0;
let shared = 0;
const submitted = [];
const plugins = {
  write: { default() { this.default = () => -1; return ++writes; } },
  bad: { default: () => "oops", resultSchema: { type: "integer" } },
  external: {
    key: ticket => ticket,
    async default(ticket, ctx) {
      submitted.push(ticket);
      await ctx.save(ticket);
      if (ticket === "failed") ctx.fail("已确认失败");
      throw new Error("回执丢失");
    },
  },
  route: {
    readOnly: true, callbacks: { "/via": { schema: { type: "string" }, resultSchema: { type: "integer" } } },
    default: ({ via, text }, ctx) => ctx.call(via, text),
  },
  count: { readOnly: true, schema: { type: "string", minLength: 1 }, default: text => text.length },
  object: { default: () => ({ n: ++shared }), key: value => value },
  other: { readOnly: true, default: () => "bad" },
};
const jr = createRuntime({ plugins });
const second = createRuntime({ plugins });
// 修改注册来源或本次钩子的接收者，都不能替换下一次执行的实现。
plugins.write.default = () => -2;
assert.deepEqual((await Promise.all([jr.call("write", 1), jr.call("write", 1)])).sort(), [1, 2]);
await assert.rejects(jr.call("bad", null), /bad.*resultSchema/);
await assert.rejects(jr.call("external", "failed"), { status: "failed" });
for (const ticket of ["first", "second"]) {
  await assert.rejects(jr.call("external", ticket), { status: "unconfirmed" });
}
const via = (name, text) => jr.call("route", { via: { ["$" + name]: {} }, text });
assert.equal(await via("count", "hello"), 5);
await assert.rejects(jr.call("external", "first"), { status: "unconfirmed" });
assert.deepEqual(submitted, ["failed", "first", "second"], "普通调用结束后仍不能重发待核对项");
await assert.rejects(via("count", 0), /回调输入.*schema/);
await assert.rejects(via("count", ""), /count.*schema/);
await assert.rejects(via("other", "ok"), /回调返回.*resultSchema/);
await assert.rejects(via("write", "x"), /只读/);
assert.equal(writes, 2);
const obj = await jr.call("object", 1);
obj.n = -1;
assert.deepEqual(await jr.call("object", 1), { n: 1 });
assert.deepEqual(await second.call("object", 1), { n: 2 });
await Promise.all([jr.close(), jr.close()]);
await assert.rejects(jr.call("write", 1), /已关闭/);
assert.deepEqual(await second.call("object", 1), { n: 2 });
await second.close();

const started = Promise.withResolvers();
const finish = Promise.withResolvers();
let runs = 0;
const managed = createRuntime({ limits: { cpu: 1, parent: 1 }, plugins: {
  parent: { uses: { parent: 1 }, callbacks: { "/via": {} }, default: ({ via }, ctx) => ctx.call(via, "x") },
  available: (_, ctx) => ctx.setUsage({ parent: 1 }).ok,
  child: { uses: { cpu: 1 }, key: value => value, default: async (_, ctx) => {
    runs++;
    assert.equal(ctx.setUsage({ cpu: 2 }).ok, false);
    started.resolve();
    await finish.promise;
    return "done";
  } },
  queued: { uses: { cpu: 1 }, default: () => ++writes },
} });
const firstWaiter = new AbortController();
const first = managed.call("parent", { via: { $child: {} } }, { signal: firstWaiter.signal });
await started.promise;
assert.equal(await managed.call("available", null), false, "等待子项时父项仍持有唯一名额");
const pending = managed.call("child", "x");
const abort = new AbortController();
const queued = managed.call("queued", null, { signal: abort.signal });
await new Promise(resolve => setImmediate(resolve));
firstWaiter.abort();
await assert.rejects(first, { status: "cancelled" });
assert.equal(await managed.call("available", null), true, "首位等待者退出应归还父项占用");
abort.abort();
await assert.rejects(queued, { status: "cancelled" });
assert.equal(writes, 2);
let closed = false;
const ending = managed.close().then(() => { closed = true; });
await assert.rejects(managed.call("queued", null), /已关闭/);
assert.equal(closed, false);
finish.resolve();
assert.equal(await pending, "done");
assert.equal(runs, 1);
await ending;
assert.equal(writes, 2, "额度释放后，已取消的排队动作仍不能执行");

for (const confirmed of [true, false]) {
  const stop = new AbortController();
  const saving = Promise.withResolvers();
  let cancelled;
  const work = createRuntime({ limits: { cpu: 1 }, plugins: {
    nested: { slots: ["/job"], default: ({ job }, ctx) => ctx.call(job) },
    available: (_, ctx) => ctx.setUsage({ cpu: 1 }).ok,
    hold: {
      uses: { cpu: 1 }, key: value => value,
      default: async (_, ctx) => {
        await ctx.save("ticket");
        saving.resolve();
        await new Promise(resolve => ctx.signal.addEventListener("abort", resolve, { once: true }));
      },
      cancel: ticket => {
        cancelled = ticket;
        if (!confirmed) throw new Error("未收到取消回执");
      },
    },
  } });
  const job = work.call("nested", { job: { $hold: null } }, { signal: stop.signal });
  await saving.promise;
  assert.equal(await work.call("available", null), false, "取消前应确实占用额度");
  stop.abort("shutdown");
  await assert.rejects(job, { status: confirmed ? "cancelled" : "unconfirmed" });
  assert.equal(cancelled, "ticket");
  assert.equal(await work.call("available", null), confirmed);
  if (!confirmed) await assert.rejects(work.call("hold", null), { status: "unconfirmed" });
  await work.close();
}

// 两份声明拼成相同名称、版本与显式键。默认入口和具名组合则确实调用同一目标。
for (const innerFirst of [true, false]) {
  const scoped = await openProject("./jr.yaml");
  try {
    if (!innerFirst) assert.equal(await scoped.call("keys.hidden", null), "outer");
    const inner = await scoped.call("keys.route", null);
    assert.match(inner, /^inner-/);
    assert.equal(await scoped.call("keys", null), inner);
    if (innerFirst) assert.equal(await scoped.call("keys.hidden", null), "outer");
  } finally {
    await scoped.close();
  }
}

// 同版换路径，已打开环境保持原绑定。回调替换参数中的 $count 在调用前没有出现。
const before = await openProject("./jr.yaml");
assert.equal(await before.call("lib", "hello"), 5);
assert.equal(await before.call("lib.size", "hello"), 5);
await assert.rejects(before.call("unrelated", "hello"), { stage: "load", message: /missing.mjs/ });
assert.equal(await before.call("route", { via: { $read: {} } }), 5);
assert.equal(await before.call("lib.combo", null), 6, "组合内回调应补绑 lib 自己的 count");
await rename("jr.yaml", "first.yaml");
await writeFile("jr.yaml", "version: 1.0.0\nexports: {actions: {count: ./next.mjs}}");
const after = await openProject("./jr.yaml");
assert.equal(await after.call("count", "hello"), 6);
assert.equal(await before.call("count", "hello"), 5);
await before.close();
assert.equal(await after.call("count", "hello"), 6);
await after.close();
