// node workflows/build-composition.ts；仅用临时项目和 PATH 中的 Bun。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtempDisposable, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { connect } from "../src/client.ts";
import { readDocument } from "../src/config.ts";
import { object } from "../src/model.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr composition-"));
const cli = join(import.meta.dirname, "../src/cli.ts");
const env: NodeJS.ProcessEnv = { ...process.env, JR_HOME: join(temp.path, "home"), HOME: temp.path, USERPROFILE: temp.path };
function invoke(cwd: string, as: string, ...args: string[]) {
  return execFileSync(process.execPath, args, {
    cwd, env: { ...env, JR_INVOKED_AS: as }, encoding: "utf8", windowsHide: true, stdio: "pipe", timeout: 45_000,
  }).trim();
}
const run = (cwd: string, ...args: string[]) => invoke(cwd, "", ...args);

const command = join(temp.path, "command");
const action = join(temp.path, "action");
await mkdir(command);
await mkdir(action);
{
  await using project = await mkdtempDisposable(join(temp.path, "math-"));
  const put = (name: string, text: string) => writeFile(join(project.path, name), text);
  await put("jr.yaml", `plugins:
  compute: {module: ./compute.mjs, slots: [/args, /op, /unused]}
  add:
    module: ./math.mjs#add
    schema: ./args.json
    resultSchema: {type: number, maximum: 10}
  fail: ./math.mjs#fail
  unrelated: ./other.mjs
  collect: {module: ./collect.mjs, slots: ["/*"]}
  count: ./count.mjs
  named: ./count.mjs#next
exports:
  cli: {sum: ./sum.yaml, go: ./go.yaml}
  actions: {total: ./total.yaml}
`);
  await put("math.mjs", `export const add = ({a, b}) => a + b;
export function fail() { throw new Error("未访问的槽位不应执行"); }`);
  await put("args.json", '{"type":"object","properties":{"a":{"type":"number"}}}');
  await put("other.mjs", "export default x => x;");
  await put("count.mjs", `let n = 0;
export const key = () => "same";
export const next = () => ++n;
export default next;`);
  await put("collect.mjs", `export default async (slots, ctx) => {
  const values = [];
  for (const slot of slots) values.push(await ctx.call(slot));
  return values;
}`);
  await put("go.yaml", "run: {$collect: [{$count: {}}, {$count: {}}, {$named: {}}, {$named: {}}]}");
  await put("compute.mjs", `export default async ({args, op, label}, ctx) => {
  const input = await ctx.get(args);
  if (Array.isArray(input) && input.some(arg => typeof arg !== "string")) throw new Error("需要原始字符串参数");
  const [a, b] = Array.isArray(input) ? input.map(Number) : [input.a, input.b];
  const sum = await ctx.call(op, {a, b});
  if (!label) return sum;
  input.a = 42;
  return {sum, label, original: await ctx.get(args)};
}`);
  const slots = "args: {$input: {}}, op: {$add: {}}, unused: {$fail: {}}";
  await put("sum.yaml", "run: {$compute: {" + slots + "}}");
  await put("total.yaml", "run: {$compute: {" + slots + ", label: {$input: literal}}}");
  assert.equal(run(project.path, cli, "sum", "7", "2"), "9");
  // 默认模块的 key 只作用于默认绑定，具名函数不能继承模块的 key。
  assert.deepEqual(JSON.parse(run(project.path, cli, "go")), [1, 1, 2, 3]);
  invoke(project.path, "global-jr", cli, "build");
  const dist = join(project.path, "dist");
  assert.deepEqual(JSON.parse(run(dist, "go.mjs")), [1, 1, 2, 3]);
  const report = await readDocument(join(dist, "build.json"));
  assert(object(report) && object(report.files));
  for (const [name, dir] of [["sum", command], ["total", action]]) {
    const file = name + ".mjs";
    const info: unknown = report.files[file];
    assert(object(info) && Array.isArray(info.inputs));
    assert.deepEqual(info.inputs.sort(), ["compute.mjs", "math.mjs", name + ".yaml"].sort());
    await copyFile(join(dist, file), join(dir, file));
  }
}

// 作者目录已释放，每个目录只有一件独立制品。
assert.equal(run(command, "sum.mjs", "7", "2"), "9");
const cwd = process.cwd();
try {
  process.chdir(action);
  const { default: total } = await import(pathToFileURL(join(action, "total.mjs")).href);
  const left = { a: 7, b: 2 };
  const right = { a: 1, b: 3 };
  const pending = Promise.all([total(left), total(right)]);
  left.a = 0;
  assert.deepEqual(await pending, [
    { sum: 9, label: { $input: "literal" }, original: { a: 7, b: 2 } },
    { sum: 4, label: { $input: "literal" }, original: { a: 1, b: 3 } },
  ]);
  // $add 的静态占位是 {}，真正的参数由 ctx.call 提供。校验必须发生在内部调用边界。
  await assert.rejects(total({ a: "7", b: 2 }), /\$add.*schema 校验失败/);
  await assert.rejects(total({ a: 9, b: 2 }), /\$add.*resultSchema 校验失败/);
} finally {
  process.chdir(cwd);
}
console.log("固定组合 CLI 与动作独立交付、按需取值、内部输入与结果校验、并发输入隔离和依赖裁剪通过");

// 来源项目相同的相对路径和私有动作名，经过中间项目转导后仍须分别绑定。
const tool = join(command, "tool.mjs");
function verify(cwd: string, ...entry: string[]) {
  const call = (...args: string[]) => run(cwd, ...entry, ...args);
  assert.match(call("via", "--help"), /tool via <text>/);
  assert.equal(call("via", "ok"), "left:ok");
  assert.equal(call("right", "ok"), "right:ok");
  assert.equal(call("direct"), "left:fixed");
  assert.throws(() => call("via", "x"), { status: 1, stderr: /schema 校验失败/ });
  assert.throws(() => call("via", "bad"), { status: 1, stderr: /resultSchema 校验失败/ });
}
{
  await using project = await mkdtempDisposable(join(temp.path, "mounted-"));
  const put = (name: string, text: string) => writeFile(join(project.path, name), text);
  for (const dir of ["left", "right", "relay"]) await mkdir(join(project.path, dir));
  await put("left/jr.yaml", `plugins:
  work: {module: ./impl.mjs, schema: ./input.json, resultSchema: {type: string}}
exports:
  cli: {"read <text>": $work, unused: {call: ./unused.mjs}}
  actions: {fixed: ./fixed.yaml}
`);
  await put("left/impl.mjs", 'export default ({text}) => text === "bad" ? 0 : "left:" + text;');
  await put("left/input.json", '{"type":"object","properties":{"text":{"minLength":2,"type":"string"}}}');
  await put("left/fixed.yaml", "run: {$work: {text: fixed}}");
  await put("relay/jr.yaml", "plugins: {origin: ../left/jr.yaml}");
  await put("right/jr.yaml", 'plugins: {work: ./impl.mjs}\nexports: {cli: {"right <text>": $work}}');
  await put("right/impl.mjs", 'export default ({text}) => "right:" + text;');
  await put("jr.yaml", `name: mounted
description: 组合命令
version: 1.0.0
plugins: {relay: ./relay/jr.yaml, r: ./right/jr.yaml}
exports:
  cli:
    tool:
      commands:
        $merge: [r#cli, {via: relay#cli/origin.read, direct: $relay.origin.fixed}]
`);
  verify(project.path, cli, "tool");
  invoke(project.path, "global-jr", cli, "build");
  invoke(project.path, "global-jr", cli, "publish");
  await copyFile(join(project.path, "feed/1.0.0/tool.mjs"), tool);
  const report = await readDocument(join(project.path, "dist/build.json"));
  assert(object(report) && object(report.files) && object(report.files["tool.mjs"]));
  const { inputs } = report.files["tool.mjs"];
  assert(Array.isArray(inputs) && Array.isArray(report.embedded));
  assert.deepEqual(report.embedded.sort(), ["r", "relay"]);
  assert.deepEqual(inputs.filter(path => typeof path === "string" && /\.[cm]?[jt]s$/.test(path)).sort(),
    ["left/impl.mjs", "right/impl.mjs"], "只打包挂载的实现，不带入 JR 管理器和调度服务");
}
verify(command, tool);
console.log("转导命令和动作：原始作用域、签名、外置输入和结果约束与独立交付通过");

// 一个独立工具只挂载改名后的批次命令，没有 serve，也没有 JR 的自举入口。
{
  await using project = await mkdtempDisposable(join(temp.path, "queue-"));
  await writeFile(join(project.path, "jr.yaml"), JSON.stringify({
    name: "queue", version: "1.0.0",
    plugins: { remote: join(import.meta.dirname, "../plugins/just-run/service/jr.yaml") },
    exports: { cli: { jobs: "remote#cli/batch" } },
  }));
  invoke(project.path, "global-jr", cli, "build");
  await copyFile(join(project.path, "dist/jobs.mjs"), join(command, "renamed.mjs"));
}
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const addr = probe.address();
assert(addr && typeof addr === "object");
const listen = "127.0.0.1:" + addr.port;
probe.close();
await once(probe, "close");
await writeFile(join(command, "service.json"), JSON.stringify({
  listen, auth: { adminTokenEnv: "JR_QUEUE_ADMIN" }, state: "state.json", init: { plugins: { echo: { module: "./echo.mjs" } } },
}));
await writeFile(join(command, "echo.mjs"), "export default input => input;");
env.JR_QUEUE_ADMIN = process.env.JR_QUEUE_ADMIN = randomUUID();
const jobs = (...args: string[]) => JSON.parse(run(command, "renamed.mjs", ...args,
  "--config", "service.json", "--token-env", "JR_QUEUE_ADMIN"));
try {
  const submitted = jobs("submit", "echo", "hello", "--start");
  const done = jobs("wait", submitted.id);
  assert.equal(done.items[0].result, "hello");
  console.log("只挂载改名后的批次命令也能独立启动服务、提交和取回结果");
} finally {
  const client = await connect({ connect: listen, tokenEnv: "JR_QUEUE_ADMIN" }).catch(() => undefined);
  if (client?.health.admin) await client.shutdown();
  // Windows 上服务返回关闭回执后，子进程可能仍短暂持有工作目录。
  await rm(command, { recursive: true, force: true, maxRetries: 8 });
}
