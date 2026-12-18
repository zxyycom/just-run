// 在仓库根目录运行：node workflows/composition.ts
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readProjectDefinition } from "../src/manifest.ts";
import { loadProject, loadProjectRequest } from "../src/project.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-composition-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
await writeFile(file("jr.yaml"), `limits: {cpu: 1, slots: 2}
exports:
  actions:
    work: {module: ./actions.mjs#work, uses: {cpu: 1}}
    simple: ./simple.yaml
    limited: ./limited.yaml
    read: {module: ./actions.mjs#read, slots: [/from]}
    write: ./actions.mjs#write
    wrapped: {module: ./wrapped.yaml, readOnly: true}
    count: ./actions.mjs
    via: ./via.yaml
`);
await writeFile(file("actions.mjs"), `
export const work = (_, ctx) => ctx.setUsage({slots: 2}).ok;
export const read = ({from}, ctx) => ctx.get(from);
let writes = 0;
export const write = () => ++writes;
let calls = 0;
export const key = value => value;
export default () => ++calls;
`);
await writeFile(file("simple.yaml"), "run: {$work: {}}");
await writeFile(file("limited.yaml"), "schedule: {limits: {slots: 1}}\nrun: {$work: {}}");
await writeFile(file("wrapped.yaml"), "run: {$write: {}}");
await writeFile(file("via.yaml"), "run: {$count: same}");
const { registry, limits } = await loadProject(file("jr.yaml"));

await test("组合内的 uses 由父调度器分配，沿用批内上限", async () => {
  const scheduler = createScheduler(limits!);
  const runtime = createRuntime(registry, [], scheduler);
  const tasks = expand({ run: { $simple: {} } }, registry);
  const [row] = await runtime.run(tasks, "parent", undefined, { limits: { slots: 1 } });
  assert.equal(row.result, false);
  assert(scheduler.inspect().some(item => item.batchId === "parent" && item.action === "work"));
  const [unlimited] = await runtime.run(tasks, "unlimited");
  assert.equal(unlimited.result, true, "同一项在没有批内上限时能取得两份额度");
});

await test("组合自身的 schedule 限制实际可用额度", async () => {
  const scheduler = createScheduler(limits!);
  const runtime = createRuntime(registry, [], scheduler);
  const [row] = await runtime.run(expand({ run: { $limited: {} } }, registry), "limited");
  assert.equal(row.result, false);
  runtime.cleanup("limited");
  scheduler.disposeBatch("limited");
  assert.deepEqual(runtime.snapshot(), []);
  assert.deepEqual(scheduler.inspect(), []);
});

await test("get 经只读组合仍须在执行写动作前拒绝", async () => {
  const runtime = createRuntime(registry);
  const tasks = expand({ run: { $read: { from: { $wrapped: {} } } } }, registry);
  await assert.rejects(runtime.run(tasks, "read"), /只读/);
  const [first] = await runtime.run(expand({ run: { $write: {} } }, registry), "write");
  assert.equal(first.result, 1);
});

await test("不同组合位置和直接调用共享同一实例的显式键，别名之间隔离", async () => {
  await writeFile(file("app.yaml"), "plugins: {left: ./jr.yaml, right: ./jr.yaml}");
  const { registry } = await loadProject(file("app.yaml"));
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

await test("定向加载同一请求时保留声明处、默认别名和具名调用的查重范围", async () => {
  await writeFile(file("aliases.yaml"), "plugins: {left: ./lib.yaml, right: ./lib.yaml, other: ./other.yaml}");
  await writeFile(file("lib.yaml"), "defaultAction: via\nexports: {actions: {via: ./via.yaml, count: ./key.mjs}}");
  await writeFile(file("other.yaml"), "plugins: {count: ./key.mjs#other}\nexports: {actions: {via: ./via.yaml}}");
  await writeFile(file("key.mjs"), `let n = 0;
export const key = x => x;
export default () => ++n;
export const other = () => 42;`);
  const owner = await readProjectDefinition(file("aliases.yaml"));
  const { registry, request } = await loadProjectRequest(owner, { tasks: [
    { id: "default", run: { $left: {} } },
    { id: "member", run: { "$left.count": "same" } },
    { id: "alias", run: { "$right.via": {} } },
    { id: "owner", run: { "$other.via": {} } },
  ] });
  const rows = await createRuntime(registry).run(request.tasks, "aliases");
  const [first, member, alias, other] = rows.map(row => row.result);
  assert.equal(first, member);
  assert.deepEqual(new Set([first, alias]), new Set([1, 2]));
  assert.equal(other, 42);
});
