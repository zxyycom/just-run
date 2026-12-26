import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, rename, symlink } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { object, type Json } from "../../plugins/contracts/model.ts";
import { isCatalogState } from "../../plugins/service/state/catalog.ts";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";

const version = "1.0.0";
const action = (action: string, alias = "lib") => ({ manifest: "./jr.yaml", alias, action });
const record = 'import { appendFileSync } from "node:fs"; const log = s => appendFileSync(process.env.JR_HOME + "/events", s);';
const sample = action("sample");
const chain = action("chain");
const job = action("job");
const original = 'export default "ticket-";';

async function provider(t: TestContext) {
  const { file, put, open, close } = await hostFixture(t);
  await put("home/events", "");
  const log = () => readFile(file("home/events"), "utf8");
  await put("host.json", {
    state: "state.json", log: "events.log",
    init: { limits: { gpu: 2, cpu: 2 }, plugins: {
      sample, chain, job, lost: action("lost"), other: action("sample", "other"),
      outer: { module: "./outer.mjs", version, slots: ["/value"] },
    } },
    catalog: { sample, chain, backup: action("sample", "other"), hidden: action("hidden"), outside: action("escape") },
  });
  await put("jr.yaml", { plugins: { lib: "./provider/jr.yaml", other: "./other/jr.yaml" } });
  await put("outer.mjs", 'export const key = () => 1; export default ({value}, ctx) => ctx.call(value);');
  await put("other/jr.yaml", { version, exports: { actions: { sample: "./act.mjs" } } });
  await put("other/act.mjs", 'export default () => "other"');
  await put("provider/jr.yaml", {
    version, plugins: { hidden: "./never.mjs", inner: "../inner/jr.yaml", submit: "./job.mjs" },
    exports: { actions: {
      sample: "./act.mjs", chain: "./run.yaml", job: "./flight.yaml", lost: "./lost.yaml", escape: "../outer.mjs",
    } },
  });
  await put("provider/never.mjs", record + 'log("未授权"); export default () => null;');
  await put("provider/act.mjs", record + [
    'import { label } from "./label.ts";',
    'export const key = input => input;',
    'export default () => { log(label); return label; };',
  ].join("\n"));
  await put("provider/label.ts", 'export const label: string = "A";');
  await put("provider/run.yaml", 'run: {$inner.echo: X}');
  await put("provider/flight.yaml", "run: {$submit: {}}");
  await put("provider/lost.yaml", "schedule: {limits: {gpu: 1}}\nrun: {$submit: '18'}");
  await put("inner/jr.yaml", {
    limits: { gpu: 2 }, exports: { actions: { echo: { module: "./echo.mjs", uses: { gpu: 2 } } } },
  });
  await put("inner/echo.mjs", 'export const key = () => 1; export default value => "inner:" + value;');
  await put("provider/job.mjs", record + [
    'import { once } from "node:events";',
    'import ticket from "./ticket.mjs";',
    'export default async (input, ctx) => {',
    '  if (input === "refused") { await ctx.save("拒绝"); log("拒"); ctx.fail("已确认失败"); }',
    '  if (typeof input === "string") { log("发" + input); await ctx.save(input); throw new Error("断线"); }',
    '  log("发"); await ctx.save("17"); process.emit("jr-hosted-ticket");',
    '  if (!ctx.signal.aborted) await once(ctx.signal, "abort"); ctx.signal.throwIfAborted();',
    '};',
    'export function resume(id) { log("查" + id); return ticket + id; }',
  ].join("\n"));
  await put("provider/ticket.mjs", original);
  return { file, put, open, close, log };
}

const activate = (host: Host, name: string, alias = name) => host.manage("register", { name, alias });
async function done(host: Host, id: string, result: string, run?: Record<string, Json>) {
  if (run) await host.submit(id, { run });
  const row = await waitForReceipt(host, id);
  assert.equal(row.items.length, 1);
  assert.partialDeepStrictEqual(row, { id, status: "done", items: [{ status: "done", result, version }] });
}

test("拒绝私有或越界激活；同版更新只在重新注册后生效，嵌套和直接调用共享新实现", async t => {
  const { open, put, log } = await provider(t);
  const host = await open();
  const nested = { $outer: { value: { $sample: {} } } };
  await assert.rejects(host.submit("private", { run: { $hidden: {} } }), { statusCode: 400, message: /未绑定实例/ });
  for (const alias of ["hidden", "outside", "../outer.mjs"]) {
    await assert.rejects(activate(host, "sample", alias), { statusCode: 409 });
  }
  await done(host, "A", "A", nested);
  await put("provider/label.ts", 'export const label: string = "B";');
  // 新键强制执行，不能用上次的缓存结果证明重载前仍执行 A。
  await done(host, "before", "A", { $sample: { probe: true } });
  await activate(host, "sample");
  await done(host, "B", "B", nested);
  await done(host, "direct", "B", { $sample: {} });
  await done(host, "other", "other", { $other: {} });
  assert.equal(await log(), "AAB", "重载前两键都执行 A，重载后嵌套与直接调用共享 B，未启用模块不导入");
});

test("组合请求更新后拒绝非法额度映射、溢出和未知动作，保留上一有效绑定", async t => {
  const { open, put } = await provider(t);
  const host = await open();
  await put("provider/run.yaml", {
    schedule: { resources: { render: { gpu: 1, cpu: 1 } }, map: { gpu: "render" } },
    run: { "$inner.echo": "Y" },
  });
  await done(host, "old-yaml", "inner:X", { $chain: {} });
  await activate(host, "chain");
  await done(host, "new-yaml", "inner:Y", { $chain: {} });
  for (const schedule of [
    { priority: 0 },
    { limits: { missing: 1 } },
    { resources: { preview: { missing: 1 } } },
    { map: { gpu: "cpu" } },
    { resources: { gpu: { cpu: Number.MAX_SAFE_INTEGER } } }, // 两份 GPU 的实际占用溢出
  ]) {
    await put("provider/run.yaml", { schedule, run: { "$inner.echo": "Z" } });
    await assert.rejects(activate(host, "chain"), { statusCode: 409 }, JSON.stringify(schedule));
  }
  await put("provider/run.yaml", 'run: {$unknown: Z}');
  await assert.rejects(activate(host, "chain"), { statusCode: 409 });
  await done(host, "kept", "inner:Y", { $chain: {} });
});

test("旧依赖缺件或被替换时不借用同名新绑定；同目录其他动作仍可用，原件归位后续查", async t => {
  const { file, put, open, close, log } = await provider(t);
  let host = await open();
  await Promise.all([
    once(process, "jr-hosted-ticket", { signal: AbortSignal.timeout(5000) }),
    host.submit("old", { run: { $job: {} } }),
  ]);
  await activate(host, "job", "backup");
  await close();
  await rename(file("provider/ticket.mjs"), file("held"));
  for (const phase of ["missing", "changed"]) {
    if (phase === "changed") await put("provider/ticket.mjs", record + 'log("误载"); export default "changed";');
    host = await open();
    const old = await host.query("old");
    assert.partialDeepStrictEqual(old, { id: "old", status: "unconfirmed", items: [{ version, status: "unconfirmed" }] });
    await done(host, phase + "-same-name", "other", { $job: {} });
    await done(host, phase + "-same-directory", "A", { $sample: { phase } });
    await close();
  }
  assert.equal(await log(), "发AA", "失配须在 import 前拒绝，同目录相邻动作仍可用");
  await put("provider/ticket.mjs", original);
  host = await open();
  await done(host, "old", "ticket-17");
  assert.equal(await log(), "发AA查17");
});

test("旧配置的组合在子动作断线后拒绝重跑，仅凭 manifest 候选仍能按原票接续", async t => {
  const { file, put, open, close, log } = await provider(t);
  const legacy = { project: "./jr.yaml", alias: "lib", action: "lost" };
  const both = { ...legacy, manifest: legacy.project };
  const config = { state: "state.json", log: "events.log" };
  const limits = { gpu: 2 };
  await put("host.json", { ...config, init: { limits, plugins: { lost: both } } });
  await assert.rejects(open(), /manifest.*project/);
  const original = { ...config, init: { limits, plugins: { lost: legacy } },
    catalog: { both, private: { ...legacy, action: "hidden" } } };
  await put("host.json", original);
  let host = await open();
  for (const alias of ["both", "private"]) await assert.rejects(activate(host, "lost", alias), { statusCode: 409 });
  await host.submit("lost", { run: { $lost: {} } });
  assert.equal((await waitForReceipt(host, "lost")).status, "unconfirmed");
  await assert.rejects(host.control("lost", "rerun"), { statusCode: 409 });
  await close();
  assert.deepEqual(JSON.parse(await readFile(file("host.json"), "utf8")), original);
  // 不能只拿同版代码替新单试跑：旧快照使用 project 标记和摘要前缀引用原组合。
  const state: unknown = JSON.parse(await readFile(file("state.json"), "utf8"));
  assert(object(state) && object(state.data) && isCatalogState(state.data.catalog));
  const { catalog } = state.data;
  assert.equal(catalog.versions[0].project, true);
  assert.equal(catalog.active.lost, "project:" + catalog.versions[0].digest);
  // 冲突的旧候选仍要拒绝，但不能阻断后续有效候选恢复原单。
  await put("host.json", { ...config, catalog: { both, recovered: action("lost") } });
  host = await open();
  await done(host, "lost", "ticket-18");
  assert.equal(await log(), "发18查18");
});

test("组合首项明确失败不遮住未确认项，重启接续完成后再结算失败", async t => {
  const { open, put, log } = await provider(t);
  let host = await open();
  await put("provider/run.yaml", { tasks: [
    { id: "first", run: { $submit: "refused" } }, { id: "second", run: { $submit: "19" } },
  ] });
  await activate(host, "chain");
  await host.submit("mixed", { run: { $chain: {} } });
  assert.equal((await waitForReceipt(host, "mixed")).status, "unconfirmed");
  host = await open();
  assert.equal((await waitForReceipt(host, "mixed")).status, "failed");
  const history = await log();
  assert.match(history, /^(?:拒发19|发19拒)查19$/);
});

test("包内私有回调、Schema 和延迟资源按修订冻结，依赖同版换件须在导入前拒绝", async t => {
  const { file, put, open, log } = await provider(t);
  let host = await open();
  // 模拟 pnpm 虚拟仓：业务包通过根链接安装，运行依赖在业务包同级。
  const modules = "node_modules/.pnpm/example@1.0.0/node_modules/";
  const pkg = modules + "example/";
  const dep = modules + "normalize/";
  await put("package.json", { dependencies: { example: version } });
  await put(pkg + "package.json", { name: "example", version, dependencies: { normalize: version } });
  await put(dep + "package.json", { name: "normalize", version, main: "index.mjs" });
  await put(dep + "index.mjs", 'export default value => value.toUpperCase();');
  await put(pkg + "jr.yaml", { resources: ["guide.txt"], plugins: { other: "./private.mjs" }, exports: { actions: {
    chain: "./run.yaml",
    sample: { module: "./act.mjs", schema: "./input.json", callbacks: { "/via": { resultSchema: { type: "string" } } } },
  } } });
  await put(pkg + "run.yaml", 'run: {$sample: {via: {$other: {}}}}');
  await put(pkg + "private.mjs", 'export default () => "pack";');
  await put(pkg + "input.json", { type: "object", required: ["via"] });
  await put(pkg + "act.mjs", [
    'import normalize from "normalize";',
    'import { readFile } from "node:fs/promises";',
    'export const key = () => 1;',
    'export default async ({via}, ctx) => normalize(await ctx.call(via, {})) + await readFile(new URL("guide.txt", import.meta.url), "utf8");',
  ].join("\n"));
  await put(pkg + "guide.txt", "1");
  await symlink(file(pkg), file("node_modules/example"), "junction");
  await put("jr.yaml", { plugins: { lib: { package: "example" }, other: "./other/jr.yaml" } });
  await rename(file("provider"), file("retired"));
  await activate(host, "chain");
  await done(host, "pack-chain", "PACK1", { $chain: {} });
  await activate(host, "sample");
  const request = { $sample: { via: { $other: {} } } };
  await assert.rejects(host.submit("schema", { run: { $sample: {} } }), { statusCode: 400, message: /via.*schema|schema.*via/ });
  await put(pkg + "guide.txt", "2");
  await done(host, "pack", "OTHER1", request);
  await activate(host, "sample");
  await done(host, "resource", "OTHER2", request);
  await put(dep + "index.mjs", 'export default value => "new-" + value;');
  await activate(host, "sample");
  await done(host, "dependency", "new-other2", request);
  await put(dep + "index.mjs", record + 'log("误载依赖"); export default value => value;');
  host = await open();
  await assert.rejects(host.submit("unverified", { run: request }), { statusCode: 400, message: /未绑定实例/ });
  await done(host, "unaffected", "other", { $other: {} });
  assert.equal(await log(), "", "同版包依赖换件时不得执行模块顶层");
});
