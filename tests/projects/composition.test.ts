import assert from "node:assert/strict";
import { test } from "node:test";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { createScheduler } from "../../plugins/execution/scheduling/scheduler.ts";
import { loadActions, prepareLocalRequest } from "../../plugins/local/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("组合内的初始占用计入父批或子批上限，清理子批后同一动作可用全部额度", async t => {
  const { put } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", {
    limits: { slots: 2 },
    plugins: { work: { module: "./work.mjs", uses: { slots: 1 } } },
    exports: { actions: { simple: "./simple.yaml", limited: "./limited.yaml" } },
  });
  await put("work.mjs", "export default (_, ctx) => ctx.setUsage({slots: 2});");
  await put("simple.yaml", "run: {$work: {}}");
  await put("limited.yaml", "schedule: {limits: {slots: 1}}\nrun: {$work: {}}");
  const { registry, limits } = await loadActions(manifest);
  assert(limits);
  const scheduler = createScheduler(limits);
  const runtime = createRuntime(registry, [], scheduler);
  const denied = { ok: false, reasons: [{ name: "slots", scope: "batch", used: 1, limit: 1 }] };
  const [child] = await runtime.run(expand({ run: { $limited: {} } }, registry), "limited");
  assert.partialDeepStrictEqual(child.result, denied);
  runtime.cleanup("limited");
  scheduler.disposeBatch("limited");
  assert.deepEqual(runtime.snapshot(), []);
  assert.deepEqual(scheduler.inspect(), []);

  const tasks = expand({ run: { $simple: {} } }, registry);
  const [parent] = await runtime.run(tasks, "parent", undefined, { limits: { slots: 1 } });
  assert.partialDeepStrictEqual(parent.result, denied);
  assert(scheduler.inspect().some(item => item.batchId === "parent" && item.action === "work"));
  const [unlimited] = await runtime.run(tasks, "unlimited");
  assert.deepEqual(unlimited.result, { ok: true });
});

test("get 经只读组合仍须在执行写动作前拒绝", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("jr.yaml", {
    plugins: { read: { module: "./actions.mjs#read", slots: ["/from"] }, write: "./actions.mjs#write" },
    exports: { actions: { wrapped: { module: "./wrapped.yaml", readOnly: true } } },
  });
  await put("wrapped.yaml", "run: {$write: {}}");
  await put("actions.mjs", `export const read = ({from}, ctx) => ctx.get(from);
    let writes = 0;
    export const write = () => ++writes;`);
  const { registry } = await loadActions(file);
  const runtime = createRuntime(registry);
  const tasks = expand({ run: { $read: { from: { $wrapped: {} } } } }, registry);
  await assert.rejects(runtime.run(tasks, "read"), /只读/);
  const [first] = await runtime.run(expand({ run: { $write: {} } }, registry), "write");
  assert.equal(first.result, 1);
});

test("显式键在默认别名和成员之间共享，不跨别名或同名的不同声明", async t => {
  const { put } = await projectWorkspace(t);
  await put("via.yaml", "run: {$count: same}");
  await put("lib.yaml", { defaultAction: "via", exports: { actions: { via: "./via.yaml", count: "./key.mjs" } } });
  await put("key.mjs", "let n = 0; export const key = x => x; export default () => ++n;");
  await put("other.yaml", { plugins: { count: "./private.mjs" }, exports: { actions: { via: "./via.yaml" } } });
  await put("private.mjs", "export const key = x => x; export default () => 42;");
  // other.via 内的 count 和本地 other.count 同名、同版本、同键，但声明不同。
  const app = await put("app.yaml", { plugins: {
    left: "./lib.yaml", right: "./lib.yaml", other: "./other.yaml", "other.count": "./key.mjs",
  } });
  const { registry, request } = await prepareLocalRequest(await readAll(app), { tasks: [
    { id: "default", run: { $left: {} } },
    { id: "member", run: { "$left.count": "same" } },
    { id: "alias", run: { "$right.via": {} } },
    { id: "owner", run: { "$other.via": {} } },
    { id: "local", run: { "$other.count": "same" } },
  ] });
  const rows = await createRuntime(registry).run(request.tasks, "aliases");
  const results = new Map(rows.map(row => [row.id, row.result]));
  assert.equal(results.get("default"), results.get("member"));
  assert.deepEqual(new Set([results.get("default"), results.get("alias"), results.get("local")]), new Set([1, 2, 3]));
  assert.equal(results.get("owner"), 42);
});
