import assert from "node:assert/strict";
import { readFile, symlink } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import type { Json } from "../../plugins/contracts/model.ts";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";

const version = "1.0.0";
const consumer = { plugins: { lib: "./provider/jr.yaml" } };
const action = (action: string) => ({ manifest: "./jr.yaml", alias: "lib", action });
const record = 'import { appendFileSync } from "node:fs"; const log = s => appendFileSync(process.env.JR_HOME + "/events", s);';
const state = { state: "state.json", log: "events.log" };

const activate = (host: Host, name: string, alias = name) => host.manage("register", { name, alias });
async function done(host: Host, id: string, result: string, run?: Record<string, Json>) {
  if (run) await host.submit(id, { run });
  const row = await waitForReceipt(host, id);
  assert.equal(row.items.length, 1);
  assert.partialDeepStrictEqual(row, { id, status: "done", items: [{ status: "done", result, version }] });
}

test("拒绝私有或越界激活；同版更新只在重新注册后生效，嵌套和直接调用共享新实现", async t => {
  const { open, put, file } = await hostFixture(t);
  const sample = action("sample");
  const outer = { module: "./outer.mjs", version, slots: ["/value"] };
  await put("host.json", { ...state, init: { plugins: { sample, outer } },
    catalog: { sample, hidden: action("hidden"), outside: action("escape") } });
  await put("jr.yaml", consumer);
  await put("outer.mjs", 'export const key = () => 1; export default ({value}, ctx) => ctx.call(value);');
  await put("provider/jr.yaml", {
    version, plugins: { hidden: "./never.mjs" },
    exports: { actions: { sample: "./act.mjs", escape: "../outer.mjs" } },
  });
  await put("provider/never.mjs", record + 'log("未授权"); export default () => null;');
  await put("provider/act.mjs", record + [
    'import { label } from "./label.mts";',
    'export const key = input => input;',
    'export default () => { log(label); return label; };',
  ].join("\n"));
  await put("provider/label.mts", 'export const label: string = "A";');
  const host = await open();
  const nested = { $outer: { value: { $sample: {} } } };
  for (const alias of ["hidden", "outside"]) {
    await assert.rejects(activate(host, "sample", alias), { statusCode: 409 });
  }
  await done(host, "A", "A", nested);
  await put("provider/label.mts", 'export const label: string = "B";');
  // 新键强制执行，不能用上次的缓存结果证明重载前仍执行 A。
  await done(host, "before", "A", { $sample: { probe: true } });
  await activate(host, "sample");
  await done(host, "B", "B", nested);
  await done(host, "direct", "B", { $sample: {} });
  assert.equal(await readFile(file("home/events"), "utf8"), "AAB");
});

test("组合请求仅在注册后换版，拒绝占用溢出和未知动作时保留上一绑定", async t => {
  const { open, put } = await hostFixture(t);
  const chain = action("chain");
  await put("host.json", { ...state, init: { limits: { gpu: 2, cpu: 2 }, plugins: { chain } }, catalog: { chain } });
  await put("jr.yaml", consumer);
  await put("provider/jr.yaml", {
    version, plugins: { inner: "../inner/jr.yaml" }, exports: { actions: { chain: "./run.yaml" } },
  });
  await put("provider/run.yaml", 'run: {$inner.echo: X}');
  await put("inner/jr.yaml", {
    limits: { gpu: 2 }, exports: { actions: { echo: { module: "./echo.mjs", uses: { gpu: 2 } } } },
  });
  await put("inner/echo.mjs", 'export const key = () => 1; export default value => "inner:" + value;');
  const host = await open();
  await put("provider/run.yaml", {
    schedule: { resources: { render: { gpu: 1, cpu: 1 } }, map: { gpu: "render" } },
    run: { "$inner.echo": "Y" },
  });
  await done(host, "old-yaml", "inner:X", { $chain: {} });
  await activate(host, "chain");
  await done(host, "new-yaml", "inner:Y", { $chain: {} });
  await put("provider/run.yaml", {
    schedule: { resources: { gpu: { cpu: Number.MAX_SAFE_INTEGER } } },
    run: { "$inner.echo": "Z" }, // 两份 GPU 换算后才溢出。
  });
  await assert.rejects(activate(host, "chain"), { statusCode: 409 });
  await put("provider/run.yaml", 'run: {$unknown: Z}');
  await assert.rejects(activate(host, "chain"), { statusCode: 409 });
  await done(host, "kept", "inner:Y", { $chain: {} });
});

test("同名同版新动作不能接续断线的旧组合；原依赖归位后只按旧票续查", async t => {
  const { file, put, open, close } = await hostFixture(t);
  const legacy = { project: "./jr.yaml", alias: "lib", action: "job" };
  const backup = action("other");
  await put("host.json", { ...state, init: { plugins: { job: legacy } }, catalog: { backup } });
  await put("jr.yaml", consumer);
  await put("provider/jr.yaml", {
    version, plugins: { submit: "./submit.mjs" }, exports: { actions: { job: "./run.yaml", other: "./other.mjs" } },
  });
  await put("provider/run.yaml", "run: {$submit: 17}");
  await put("provider/other.mjs", 'export default () => "new";');
  await put("provider/submit.mjs", record + `
    import ticket from "./ticket.mjs";
    export default async (id, ctx) => { log("发"); await ctx.save(id); throw Error("断线"); }
    export function resume(id) { log("查" + id); return ticket + id; }
  `);
  const original = 'export default "ticket-";';
  await put("provider/ticket.mjs", original);
  const log = () => readFile(file("home/events"), "utf8");
  let host = await open();
  await host.submit("old", { run: { $job: {} } });
  assert.equal((await waitForReceipt(host, "old")).status, "unconfirmed");
  await assert.rejects(host.control("old", "rerun"), { statusCode: 409 });
  await activate(host, "job", "backup");
  await close();

  // 不再提供 init。恢复只能从受信候选里找出旧组合，不能只按版本匹配。
  await put("host.json", { ...state, catalog: { backup, original: action("job") } });
  await put("provider/ticket.mjs", record + 'log("误载"); export default "changed";');
  host = await open();
  assert.equal((await host.query("old")).status, "unconfirmed");
  await done(host, "new", "new", { $job: {} });
  await close();
  assert.equal(await log(), "发", "须在导入前拒绝被替换的依赖");
  await put("provider/ticket.mjs", original);
  host = await open();
  await done(host, "old", "ticket-17");
  assert.equal(await log(), "发查17");
});

test("组合首项明确失败不遮住未确认项，重启接续完成后再结算失败", async t => {
  const { file, open, put } = await hostFixture(t);
  await put("host.json", { ...state, init: { plugins: { chain: action("chain") } } });
  await put("jr.yaml", consumer);
  await put("provider/jr.yaml", {
    version, plugins: { submit: "./submit.mjs" }, exports: { actions: { chain: "./run.yaml" } },
  });
  await put("provider/submit.mjs", record + `
    export default async (input, ctx) => {
      await ctx.save(input);
      if (input === "refused") { log("拒"); ctx.fail("已确认失败"); }
      log("发" + input);
      throw Error("断线");
    }
    export function resume(id) { log("查" + id); return id; }
  `);
  await put("provider/run.yaml", { tasks: [
    { id: "first", run: { $submit: "refused" } }, { id: "second", run: { $submit: "19" } },
  ] });
  let host = await open();
  await host.submit("mixed", { run: { $chain: {} } });
  assert.equal((await waitForReceipt(host, "mixed")).status, "unconfirmed");
  host = await open();
  assert.equal((await waitForReceipt(host, "mixed")).status, "failed");
  const history = await readFile(file("home/events"), "utf8");
  assert.match(history, /^(?:拒发19|发19拒)查19$/);
});

test("包内私有回调、Schema 和延迟资源按修订冻结，依赖同版换件须在导入前拒绝", async t => {
  const { file, put, open } = await hostFixture(t);
  const sample = action("sample");
  const other = { module: "./other.mjs", version };
  await put("host.json", { ...state, init: { plugins: { chain: action("chain"), sample, other } }, catalog: { sample } });
  await put("other.mjs", 'export default () => "other";');
  await put("home/events", "");
  await put("jr.yaml", { plugins: { lib: { package: "example" } } });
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
  let host = await open();
  await done(host, "pack-chain", "PACK1", { $chain: {} });
  const request = { $sample: { via: { $other: {} } } };
  await assert.rejects(host.submit("schema", { run: { $sample: {} } }), { statusCode: 400, message: /via.*schema|schema.*via/ });
  await put(pkg + "guide.txt", "2");
  await done(host, "pack", "OTHER1", request);
  await activate(host, "sample");
  await done(host, "resource", "OTHER2", request);
  await put(dep + "index.mjs", record + 'log("误载依赖"); export default value => value;');
  host = await open();
  await assert.rejects(host.submit("unverified", { run: request }), { statusCode: 400, message: /未绑定实例/ });
  await done(host, "unaffected", "other", { $other: {} });
  assert.equal(await readFile(file("home/events"), "utf8"), "", "同版包依赖换件时不得执行模块顶层");
});
