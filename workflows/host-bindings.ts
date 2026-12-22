// node workflows/host-bindings.ts：受信动作、同版切换和恢复；只使用隔离目录和本地合成包。
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtempDisposable, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import type { Json } from "../src/model.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-host-bindings-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
await mkdir(file("home"));
async function put(path: string, data: unknown) {
  await mkdir(dirname(file(path)), { recursive: true });
  await writeFile(file(path), typeof data === "string" ? data : JSON.stringify(data));
}

const version = "1.0.0";
const action = (action: string, alias = "lib") => ({ project: "./jr.yaml", alias, action });
const config = file("host.json");
const log = () => readFile(file("home/events"), "utf8");
const record = 'import { appendFileSync } from "node:fs"; const log = s => appendFileSync(process.env.JR_HOME + "/events", s);';
const sample = action("sample");
const chain = action("chain");
const job = action("job");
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
await put("inner/jr.yaml", { limits: { gpu: 2 }, plugins: { echo: { module: "./echo.mjs", uses: { gpu: 2 } } } });
await put("inner/echo.mjs", 'export const key = () => 1; export default value => "inner:" + value;');
await put("provider/job.mjs", record + [
  'import { once } from "node:events";',
  'import ticket from "./ticket.mjs";',
  'export default async (input, ctx) => {',
  '  if (input === "refused") { await ctx.save("拒绝"); log("拒"); ctx.fail("已确认失败"); }',
  '  if (typeof input === "string") { log("发" + input); await ctx.save(input); throw new Error("断线"); }',
  '  log("发"); await ctx.save("17"); process.emit("jr-hosted-ticket");',
  '  await once(ctx.signal, "abort"); ctx.signal.throwIfAborted();',
  '};',
  'export function resume(id) { log("查" + id); return ticket + id; }',
].join("\n"));
const original = 'export default "ticket-";';
await put("provider/ticket.mjs", original);

let host = await openHost(config);
const activate = (name: string, alias = name) => host.manage("register", { name, alias });
async function settled(id: string) {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (view.status !== "running" && view.status !== "queued") return view;
    if (Date.now() > end) assert.fail("等待回执超时：" + JSON.stringify(view));
    await delay(5);
  }
}

async function done(id: string, result: string, run?: Record<string, Json>) {
  if (run) await host.submit(id, { run });
  const row = await settled(id);
  assert.equal(row.items.length, 1);
  assert.partialDeepStrictEqual(row, { id, status: "done", items: [{ status: "done", result, version }] });
}

try {
  const nested = { $outer: { value: { $sample: {} } } };
  await assert.rejects(host.submit("private", { run: { $hidden: {} } }), { statusCode: 400, message: /未绑定实例/ });
  for (const alias of ["hidden", "outside", "../outer.mjs"]) {
    await assert.rejects(activate("sample", alias), { statusCode: 409 });
  }
  await done("A", "A", nested);
  await put("provider/label.ts", 'export const label: string = "B";');
  // 新键强制执行，不能用上次的缓存结果证明重载前仍执行 A。
  await done("before", "A", { $sample: { probe: true } });
  await activate("sample");
  await done("B", "B", nested);
  await done("direct", "B", { $sample: {} });
  await done("other", "other", { $other: {} });
  assert.equal(await log(), "AAB", "重载前两键都执行 A，重载后嵌套与直接调用共享 B，未启用模块不导入");

  await put("provider/run.yaml", {
    schedule: { resources: { render: { gpu: 1, cpu: 1 } }, map: { gpu: "render" } },
    run: { "$inner.echo": "Y" },
  });
  await done("old-yaml", "inner:X", { $chain: {} });
  await activate("chain");
  await done("new-yaml", "inner:Y", { $chain: {} });
  for (const schedule of [
    { priority: 0 },
    { limits: { missing: 1 } },
    { resources: { preview: { missing: 1 } } },
    { map: { gpu: "cpu" } },
    { resources: { gpu: { cpu: Number.MAX_SAFE_INTEGER } } }, // 两份 GPU 的实际占用溢出
  ]) {
    await put("provider/run.yaml", { schedule, run: { "$inner.echo": "Z" } });
    await assert.rejects(activate("chain"), { statusCode: 409 }, JSON.stringify(schedule));
  }
  await put("provider/run.yaml", 'run: {$unknown: Z}');
  await assert.rejects(activate("chain"), { statusCode: 409 });
  await done("kept", "inner:Y", { $chain: {} });
  const saved = once(process, "jr-hosted-ticket", { signal: AbortSignal.timeout(5000) });
  await host.submit("old", { run: { $job: {} } });
  await saved;
  await activate("job", "backup");
} finally {
  await host.close();
}

await rename(file("provider/ticket.mjs"), file("held"));
for (const phase of ["missing", "changed"]) {
  if (phase === "changed") await put("provider/ticket.mjs", record + 'log("误载"); export default "changed";');
  host = await openHost(config);
  try {
    const old = await host.query("old");
    assert.partialDeepStrictEqual(old, { id: "old", status: "unconfirmed", items: [{ version, status: "unconfirmed" }] });
    await done(phase + "-same-name", "other", { $job: {} });
    await done(phase + "-same-directory", "B", { $sample: {} });
    assert.equal(await log(), "AAB发", "失配须在 import 前拒绝，同目录相邻动作仍可用");
  } finally {
    await host.close();
  }
}
await put("provider/ticket.mjs", original);
host = await openHost(config);
try {
  await done("old", "ticket-17");
  assert.equal(await log(), "AAB发查17");
  console.log("同版函数、组合、回退、缺件和换件隔离；实际执行", await log());

  // 子动作已经取得回执，普通异常不能让组合变成可重跑的终态失败。
  await host.submit("lost", { run: { $lost: {} } });
  assert.equal((await settled("lost")).status, "unconfirmed");
  await assert.rejects(host.control("lost", "rerun"), { statusCode: 409 });
  await host.close();
  host = await openHost(config);
  await done("lost", "ticket-18");
  assert.equal(await log(), "AAB发查17发18查18");

  // 组合首项的明确失败不能遮住另一个未确认项；两项并发，不限定谁先返回。
  await put("provider/run.yaml", { tasks: [
    { id: "first", run: { $submit: "refused" } }, { id: "second", run: { $submit: "19" } },
  ] });
  await activate("chain");
  await host.submit("mixed", { run: { $chain: {} } });
  assert.equal((await settled("mixed")).status, "unconfirmed");
  await host.close();
  host = await openHost(config);
  assert.equal((await settled("mixed")).status, "failed");
  const history = await log();
  assert.match(history, /^AAB发查17发18查18(?:拒发19|发19拒)查19$/);
  console.log("未知额度拒绝切换；断线时拒绝重跑，原票接续后按各子项结算", history);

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
  await activate("chain");
  await done("pack-chain", "PACK1", { $chain: {} });
  await activate("sample");
  const request = { $sample: { via: { $other: {} } } };
  await assert.rejects(host.submit("schema", { run: { $sample: {} } }), { statusCode: 400, message: /via.*schema|schema.*via/ });
  await put(pkg + "guide.txt", "2");
  await done("pack", "OTHER1", request);
  await activate("sample");
  await done("resource", "OTHER2", request);
  await put(dep + "index.mjs", 'export default value => "new-" + value;');
  await activate("sample");
  await done("dependency", "new-other2", request);
  await put(dep + "index.mjs", record + 'log("误载依赖"); export default value => value;');
  await host.close();
  host = await openHost(config);
  await assert.rejects(host.submit("unverified", { run: request }), { statusCode: 400, message: /未绑定实例/ });
  await done("unaffected", "other", { $other: {} });
  assert.equal(await log(), history, "同版包依赖换件时不得执行模块顶层");
  console.log("移走作者目录后，包内组合与私有回调、Schema、延迟资源、同名同版依赖切换通过");
} finally {
  await host.close();
}
