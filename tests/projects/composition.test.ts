import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readProjectDefinition } from "../../plugins/project/manifest.ts";
import { loadProject, loadProjectRequest } from "../../plugins/project/loader.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../packages/runtime/core/runtime.ts";
import { createScheduler } from "../../packages/runtime/scheduling/scheduler.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function project(t: TestContext) {
  const { put } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", `limits: {cpu: 1, slots: 2}
exports:
  actions:
    work: {module: ./actions.mjs#work, uses: {cpu: 1}}
    simple: ./simple.yaml
    limited: ./limited.yaml
    read: {module: ./actions.mjs#read, slots: [/from]}
    write: ./actions.mjs#write
    wrapped: {module: ./wrapped.yaml, readOnly: true}
`);
  await put("actions.mjs", `
export const work = (_, ctx) => ctx.setUsage({slots: 2}).ok;
export const read = ({from}, ctx) => ctx.get(from);
let writes = 0;
export const write = () => ++writes;
`);
  await put("simple.yaml", "run: {$work: {}}");
  await put("limited.yaml", "schedule: {limits: {slots: 1}}\nrun: {$work: {}}");
  await put("wrapped.yaml", "run: {$write: {}}");
  return loadProject(manifest);
}

test("组合内的 uses 由父调度器分配，沿用批内上限", async t => {
  const { registry, limits } = await project(t);
  assert(limits);
  const scheduler = createScheduler(limits);
  const runtime = createRuntime(registry, [], scheduler);
  const tasks = expand({ run: { $simple: {} } }, registry);
  const [row] = await runtime.run(tasks, "parent", undefined, { limits: { slots: 1 } });
  assert.equal(row.result, false);
  assert(scheduler.inspect().some(item => item.batchId === "parent" && item.action === "work"));
  const [unlimited] = await runtime.run(tasks, "unlimited");
  assert.equal(unlimited.result, true, "同一项在没有批内上限时能取得两份额度");
});

test("组合自身的 schedule 限制实际可用额度", async t => {
  const { registry, limits } = await project(t);
  assert(limits);
  const scheduler = createScheduler(limits);
  const runtime = createRuntime(registry, [], scheduler);
  const [row] = await runtime.run(expand({ run: { $limited: {} } }, registry), "limited");
  assert.equal(row.result, false);
  runtime.cleanup("limited");
  scheduler.disposeBatch("limited");
  assert.deepEqual(runtime.snapshot(), []);
  assert.deepEqual(scheduler.inspect(), []);
});

test("get 经只读组合仍须在执行写动作前拒绝", async t => {
  const { registry } = await project(t);
  const runtime = createRuntime(registry);
  const tasks = expand({ run: { $read: { from: { $wrapped: {} } } } }, registry);
  await assert.rejects(runtime.run(tasks, "read"), /只读/);
  const [first] = await runtime.run(expand({ run: { $write: {} } }, registry), "write");
  assert.equal(first.result, 1);
});

async function keyedProject(t: TestContext) {
  const { put } = await projectWorkspace(t);
  await put("via.yaml", "run: {$count: same}");
  await put("lib.yaml", "defaultAction: via\nexports: {actions: {via: ./via.yaml, count: ./key.mjs}}");
  await put("key.mjs", `let n = 0;
export const key = x => x;
export default () => ++n;
export const other = () => 42;`);
  return put;
}

test("不同组合位置和直接调用共享同一实例的显式键，别名之间隔离", async t => {
  const put = await keyedProject(t);
  const app = await put("app.yaml", "plugins: {left: ./lib.yaml, right: ./lib.yaml}");
  const { registry } = await loadProject(app);
  const tasks = expand({ tasks: [
    { id: "a", run: { "$left.via": {} } },
    { id: "b", run: { "$left.via": {} } },
    { id: "direct", run: { "$left.count": "same" } },
  ] }, registry);
  const runtime = createRuntime(registry);
  const rows = await runtime.run(tasks, "shared");
  assert.deepEqual(rows.map(row => row.result), [1, 1, 1]);
  const [other] = await runtime.run(expand({ run: { "$right.via": {} } }, registry), "other");
  assert.equal(other.result, 2);
});

test("定向加载同一请求时保留声明处、默认别名和具名调用的查重范围", async t => {
  const put = await keyedProject(t);
  const app = await put("aliases.yaml", "plugins: {left: ./lib.yaml, right: ./lib.yaml, other: ./other.yaml}");
  await put("other.yaml", "plugins: {count: ./key.mjs#other}\nexports: {actions: {via: ./via.yaml}}");
  const owner = await readProjectDefinition(app);
  const { registry, request } = await loadProjectRequest(owner, { tasks: [
    { id: "default", run: { $left: {} } },
    { id: "member", run: { "$left.count": "same" } },
    { id: "alias", run: { "$right.via": {} } },
    { id: "owner", run: { "$other.via": {} } },
  ] });
  const rows = await createRuntime(registry).run(request.tasks, "aliases");
  const results = new Map(rows.map(row => [row.id, row.result]));
  assert.equal(results.get("default"), results.get("member"));
  assert.deepEqual(new Set([results.get("default"), results.get("alias")]), new Set([1, 2]));
  assert.equal(results.get("owner"), 42);
});
