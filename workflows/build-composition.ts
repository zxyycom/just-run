// node workflows/build-composition.ts；仅用临时项目和 PATH 中的 Bun。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compositionBindings, writeComposition } from "../plugins/build/composition.ts";
import { connect } from "../src/client.ts";
import { readDocument } from "../src/config.ts";
import { readProjectDefinition } from "../src/manifest.ts";
import { object } from "../src/model.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr composition-"));
const cli = join(import.meta.dirname, "../src/cli.ts");
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: join(temp.path, "home"),
  HOME: temp.path, USERPROFILE: temp.path, TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path,
};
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
  const file = join(temp.path, "app.yaml");
  await writeFile(file, "plugins: {lib.run: ./sibling.mjs, lib: ./empty.yaml}");
  await writeFile(join(temp.path, "empty.yaml"), "defaultAction: run\nplugins: {}");
  await assert.rejects(compositionBindings(await readProjectDefinition(file)), /缺少默认动作 run/);
}
{
  const file = join(temp.path, "aliases.yaml");
  const lib = join(temp.path, "lib.yaml");
  await writeFile(file, "plugins: {left: ./lib.yaml, right: ./lib.yaml}");
  const owner = await readProjectDefinition(file);
  // 在选取第二个别名时切换同一路径的声明，不依赖文件时间戳或并发时序。
  function revised(next: string) {
    writeFileSync(lib, "exports: {cli: {go: ./go.mjs}}");
    return compositionBindings({ ...owner, refs: {
      left: owner.refs.left,
      get right() { writeFileSync(lib, next); return owner.refs.right; },
    } });
  }
  assert.deepEqual([...(await revised("plugins: {go: ./go.mjs}")).keys()], ["right.go"]);
  await assert.rejects(revised("plugins: {back: ./aliases.yaml}"), /项目循环依赖/);
  await assert.rejects(revised("defaultAction: missing"), /缺少默认动作 missing/);
}
{
  await using project = await mkdtempDisposable(join(temp.path, "math-"));
  const put = (name: string, text: string) => writeFile(join(project.path, name), text);
  await put("jr.yaml", `plugins:
  compute:
    module: ./compute.mjs
    slots: [/args]
    callbacks:
      /op: {schema: ./operands.json, resultSchema: {type: number, minimum: 0}}
      /unused: {}
  add:
    module: ./math.mjs#add
    schema: ./args.json
    resultSchema: {type: number, maximum: 10}
  fail: ./math.mjs#fail
  unrelated: ./other.mjs
  collect: {module: ./collect.mjs, slots: ["/*"]}
  count: ./count.mjs
  named: ./count.mjs#next
  left: ./lib.yaml
  right: ./lib.yaml
  other: ./other.yaml
exports:
  cli: {sum: ./sum.yaml, go: ./go.yaml}
  actions: {total: ./total.yaml}
`);
  await put("math.mjs", `export const add = ({a, b}) => a + b;
export function fail() { throw new Error("未访问的槽位不应执行"); }`);
  await put("operands.json", '{"type":"object","required":["b"],"properties":{"b":{"type":"number"}}}');
  await put("args.json", '{"type":"object","required":["a"],"properties":{"a":{"type":"number"}}}');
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
  // 同前缀的两个入口共用一个显式键；换前缀要新调用，换项目则绑定另一份私有实现。
  const lib = (readOnly: boolean) => put("lib.yaml", `plugins: {count: ./count.mjs}
exports:
  actions:
    first: ./via.yaml
    second: {module: ./via.yaml, readOnly: ${readOnly}}
    inner: ./inner.yaml
`);
  await lib(false);
  await put("via.yaml", "run: {$inner: {}}");
  await put("inner.yaml", "run: {$count: marker}");
  // 两个提供方内部都以无前缀的 inner 调用同一份请求，只有私有 count 不同。
  await put("other.yaml", "plugins: {count: ./other.mjs}\nexports: {actions: {first: ./via.yaml, inner: ./inner.yaml}}");
  await put("go.yaml", `run: {$collect: [{$count: {}}, {$count: {}}, {$named: {}}, {$named: {}},
  {$left.first: {}}, {$left.second: {}}, {$right.first: {}}, {$other.first: {}}]}`);
  await put("compute.mjs", `export default async ({args, op, label}, ctx) => {
  const input = await ctx.get(args);
  if (Array.isArray(input) && input.some(arg => typeof arg !== "string")) throw new Error("需要原始字符串参数");
  const [a, b] = Array.isArray(input) ? input.map(Number) : [input.a, input.b];
  const sum = await ctx.call(op, {a, b});
  if (!label) return sum;
  input.a = 42;
  return {sum, label, original: await ctx.get(args)};
}`);
  const slots = (unused = "{$fail: {}}") => "args: {$input: {}}, op: {$add: {}}, unused: " + unused;
  await put("total.yaml", "run: {$compute: {" + slots() + ", label: {$input: literal}}}");
  // 未取用的回调仍须在构建时绑定，且只能给出空占位。
  for (const [target, stderr] of [
    ["{$fail: {a: 1}}", /\/unused.*回调必须使用空对象/],
    ["{$missing: {}}", /固定组合需要本地绑定 \$missing/],
  ] as const) {
    await put("sum.yaml", "run: {$compute: {" + slots(target) + "}}");
    assert.throws(() => invoke(project.path, "global-jr", cli, "build"), { status: 1, stderr });
  }
  await put("sum.yaml", "run: {$compute: {" + slots() + "}}");
  assert.equal(run(project.path, cli, "sum", "7", "2"), "9");
  // 默认模块的 key 只作用于默认绑定，具名函数不能继承模块的 key。
  const expected = [1, 1, 2, 3, 4, 4, 5, "marker"];
  assert.deepEqual(JSON.parse(run(project.path, cli, "go")), expected);
  invoke(project.path, "global-jr", cli, "build");
  const dist = join(project.path, "dist");
  assert.deepEqual(JSON.parse(run(dist, "go.mjs")), expected);
  const report = await readDocument(join(dist, "build.json"));
  assert(object(report) && object(report.files));
  for (const [name, dir] of [["sum", command], ["total", action]]) {
    const file = name + ".mjs";
    const info: unknown = report.files[file];
    assert(object(info) && Array.isArray(info.inputs));
    assert.deepEqual(info.inputs.sort(), ["compute.mjs", "math.mjs", name + ".yaml"].sort());
    await copyFile(join(dist, file), join(dir, file));
  }
  // 两个错误都在展开 go 时确定，无需重启 CLI、编译运行时和其他制品。
  const owner = await readProjectDefinition(join(project.path, "jr.yaml"));
  const prepareGo = async () => writeComposition({
    entry: { source: join(project.path, "go.yaml"), composition: "cli", readOnly: false },
    project: owner, locals: await compositionBindings(owner), embedded: new Set(), providers: new Map(),
    main: join(temp.path, "go.js"), runtimeModule: join(import.meta.dirname, "../plugins/build/standalone.ts"),
  });
  await lib(true);
  await assert.rejects(prepareGo(), /只读组合.*\$inner/);
  await lib(false);
  // other.first 经另一作用域回到已生成的 left.first，其子请求 inner.yaml 正是本路径的祖先。
  await put("other.yaml", "plugins: {left: ./lib.yaml}\nexports: {actions: {first: ./inner.yaml, count: ./back.yaml}}");
  await put("back.yaml", "run: {$left.first: {}}");
  await assert.rejects(prepareGo(), /inner\.yaml.*固定组合循环引用/);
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
  // {} 不满足任一输入契约；实参和结果分别构造只违反其中一方的情况。
  await assert.rejects(total({ a: 7, b: "2" }), /\$compute\/op.*回调输入.*schema 校验失败/);
  await assert.rejects(total({ a: "7", b: 2 }), /\$add.*schema 校验失败/);
  await assert.rejects(total({ a: 9, b: 2 }), /\$add.*resultSchema 校验失败/);
  await assert.rejects(total({ a: -3, b: 2 }), /\$compute\/op.*回调返回.*resultSchema 校验失败/);
} finally {
  process.chdir(cwd);
}
console.log("固定组合 CLI 与动作独立交付、按需取值、回调双方输入与结果校验、并发输入隔离和依赖裁剪通过");

// 来源项目相同的相对路径和私有动作名，经过中间项目转导后仍须分别绑定。
const tool = join(command, "tool.mjs");
function verify(cwd: string, invocation: string, as: string, ...entry: string[]) {
  const call = (...args: string[]) => invoke(cwd, as, ...entry, ...args);
  assert(call("via", "--help").startsWith("用法：" + invocation + " via <text>"));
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
        # 只运行第二个固定分支 direct，它不能依赖 first 分支的局部声明。
        $merge: [r#cli, {via: relay#cli/origin.read, first: $relay.origin.fixed, direct: $relay.origin.fixed}]
`);
  verify(project.path, "jr tool", "jr", cli, "tool");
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
verify(command, "node tool.mjs", "", tool);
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
