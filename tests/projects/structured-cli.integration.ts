// node tests/projects/structured-cli.integration.ts；用临时项目验证源码与单文件命令。
import { sourceLauncher as src } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { object } from "../../plugins/contracts/model.ts";
import { helpExamples } from "../support/help.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr structured-"));
const root = join(import.meta.dirname, "../..");
const standalone = join(temp.path, "tools.mjs");
const payload = { profile: "inside", $ref: "#/literal" };
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: join(temp.path, "home"),
  HOME: temp.path, USERPROFILE: temp.path, TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path,
};
function execute(as: string | undefined, cwd: string, ...args: string[]) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, args, {
    cwd, env: { ...env, JR_INVOKED_AS: as, JR_TEST_MARKER: join(cwd, "loaded") }, encoding: "utf8", windowsHide: true, timeout: 60_000,
  });
  if (error) throw error;
  assert.equal(status, 0, stderr);
  return stdout;
}
const run = execute.bind(null, undefined);
const global = execute.bind(null, "global-jr");

function verify(cwd: string, invocation: string, as: string | undefined, ...entry: string[]) {
  const marker = join(cwd, "loaded");
  const invoke = (...args: string[]) => execute(as, cwd, ...entry, ...args);
  const help = invoke("--help");
  assert.match(help, /工具箱/);
  assert.match(help, /操作说明：tools\n第二段/);
  assert.deepEqual(helpExamples(help), [invocation + " models list abc", { file: "{name} {cli}", run: true }]);
  assert(!existsSync(marker), "构建和显示帮助不应加载业务模块");
  assert.deepEqual(JSON.parse(invoke("models", "list", "a b")), { model: "a b" });
  assert(existsSync(marker), "实际执行应加载模块");
  assert.equal(invoke("x", "--run").trim(), "dep:x:true");
  assert(invoke("other", "--help").includes(invocation + " other <file> [--run]"));
  assert.equal(invoke("other", "x", "--run").trim(), "dep:x:true");
  assert.equal(invoke("hidden", "x", "--run").trim(), "dep:x:true");
  assert.deepEqual(JSON.parse(invoke("echo", "a b")), { text: "a b" });
}

{
  await using project = await mkdtempDisposable(join(temp.path, "author-"));
  const put = (name: string, value: string) => writeFile(join(project.path, name), value);
  await mkdir(join(project.path, "dep"));
  await put("dep/jr.yaml", `defs:
  handler: {module: ./action.mjs#run, resultSchema: {type: string}}
  internal: {commands: {"<file> [--run]": $inner}}
plugins: {inner: $/defs/handler}
exports:
  cli:
    "wrapped <file> [--run]": $inner
  actions:
    process: {$ref: "#/defs/handler"}
`);
  await put("dep/action.mjs", 'export const run = ({file, run}) => "dep:" + file + ":" + run;');
  await put("jr.yaml", `name: toolkit
version: 1.0.0
description: 工具箱
example: {args: [default]}
plugins: {lib: ./dep/jr.yaml}
exports:
  actions:
    inspect: ./inspect.mjs
    hi:
      module: ./hi.mjs
      example: {module: "$/defs/missing", "$": "{name}", data: [false, null, {"$ref": "#/missing"}]}
  cli:
    hi: {call: $hi}
    raw: {module: ./broken.mjs, example: {args: [profiles]}}
    tools:
      help: |-
        操作说明：{name}
        第二段
      examples: ["{cli} models list abc", {file: "{name} {cli}", run: true}]
      commands:
        "models list <model>": ./models.ts#list
        "<file> [--run]": $lib.process
        other: lib#cli/wrapped
        hidden: lib#/defs/internal
        "echo <text>": ./echo.yaml
        "read <manifest> [--profile <name>]": {call: $inspect, help: 传 JSON 文件，- 表示标准输入}
        where: {call: ./inspect.mjs#where, alias: at}
        "choice <entry>": ./inspect.mjs#choice
        broken: ./broken.mjs
    quick:
      examples: [{file: "$/defs/missing", run: true}]
      "<file> [--run]": $lib.process
`);
  await put("models.ts", `import { writeFileSync } from "node:fs";
writeFileSync(process.env.JR_TEST_MARKER!, "");
export function list(input: { model: string }) { return input; }`);
  await put("broken.mjs", 'throw new Error("未选择的分支不应初始化"); export default () => "broken";');
  await put("hi.mjs", 'export default value => typeof value === "string" ? "hello " + value : "hello";');
  await put("echo.yaml", "run: {$input: {}}");
  await put("inspect.mjs", `import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { json } from "node:stream/consumers";
export function where(_, {cli: {cwd, projectDir = null, commandDir = null, command}}) {
  return {cwd, projectDir, commandDir, command};
}
export async function choice({entry}, {cli}) {
  const text = await readFile(resolve(cli.projectDir ?? cli.cwd, "choice.txt"), "utf8");
  const next = JSON.parse(execFileSync(process.execPath, [entry, "where"], {encoding: "utf8"}));
  return {cwd: cli.cwd, text, nextProject: next.projectDir};
}
export default async function inspect({manifest, profile}, {cli}) {
  const doc = manifest === "-" ? await json(cli.stdin()) : JSON.parse(await readFile(resolve(cli.cwd, manifest), "utf8"));
  return {manifest: doc, profile: profile ?? null};
}`);
  await mkdir(join(project.path, "consumer"));
  await put("consumer/jr.yaml", "plugins: {pack: ../jr.yaml}");
  const consumer = join(project.path, "consumer");
  const fromPack = (cwd: string, entry: string, ...args: string[]) =>
    global(cwd, entry, "project", "run", "--project", ".", "pack", ...args);
  const sourceHelp = fromPack(consumer, src, "tools", "--help");
  assert(!existsSync(join(consumer, "loaded")), "源码挂载显示帮助不应加载业务模块");
  assert.match(sourceHelp, /^用法：global-jr project run --project \. pack tools /);
  assert.match(sourceHelp, /操作说明：tools\n第二段/);
  assert.deepEqual(helpExamples(sourceHelp), ["global-jr project run --project . pack tools models list abc", { file: "{name} {cli}", run: true }]);
  assert.equal(run(project.path, src, "quick", "x", "--run").trim(), "dep:x:true");
  const out = join(temp.path, "jr");
  run(root, src, "build", out);
  const jr = join(out, "just-run.min.mjs");
  global(project.path, jr, "build");
  global(project.path, jr, "publish");
  const installed = join(project.path, "installed");
  await mkdir(installed);
  await put("installed/jr.yaml", "plugins: {pack: ../feed/jr.yaml}");
  global(installed, jr, "install", "--project", ".");
  assert.equal(fromPack(installed, jr, "tools", "--help"), sourceHelp);
  const info = (name: string): unknown => JSON.parse(global(installed, jr, "plugin", "info", name, "--alias", "pack", "--project", "."));
  function example(name: string) {
    const entry = info(name);
    assert(object(entry) && entry.kind === "cli" && entry.name === name && entry.alias === "pack");
    return entry.example;
  }
  assert.equal(example("tools"), "jr tools models list abc");
  assert.deepEqual(example("quick"), { file: "$/defs/missing", run: true });
  assert.deepEqual(example("raw"), { args: ["profiles"] });
  const hi = info("hi");
  assert(Array.isArray(hi) && hi.length === 2 && hi.every(object));
  const command = hi.find(item => item.kind === "cli");
  const action = hi.find(item => item.kind === "action");
  assert(command?.name === "hi" && action?.name === "pack.hi");
  assert.deepEqual(command.example, { args: ["default"] });
  assert.deepEqual(action.example, { module: "$/defs/missing", $: "{name}", data: [false, null, { $ref: "#/missing" }] });
  assert(!("module" in action || "spec" in action));
  assert.equal(fromPack(installed, jr, "hi").trim(), "hello");
  assert.deepEqual(JSON.parse(global(installed, jr, "run", "pack.hi", "Jin")), [{ id: "default", result: "hello Jin" }]);
  assert(!existsSync(join(installed, "loaded")), "已安装命令显示帮助不应加载业务模块");
  await copyFile(join(project.path, "feed/1.0.0/tools.mjs"), standalone);
  // 显式使用方只作用于这次命令；从业务内部另起的独立命令不继承它。
  await put("choice.txt", "CWD");
  for (const [entry, app] of [[src, "consumer"], [jr, "installed"]]) {
    await put(app + "/choice.txt", "APP");
    const result = global(project.path, entry, "project", "run", "--project", app, "pack", "tools", "choice", standalone);
    assert.deepEqual(JSON.parse(result), { cwd: project.path, text: "APP", nextProject: null });
  }
  // 数据路径相对调用目录，而非命令清单或组合请求所在目录。
  await put("consumer/jr.yaml", "plugins: {pack: ../jr.yaml}\nexports: {cli: {review: pack#cli/tools}}");
  const cwd = join(project.path, "consumer", "sub");
  await mkdir(cwd);
  await put("consumer/sub/data.json", JSON.stringify(payload));
  assert.deepEqual(JSON.parse(execute("jr", cwd, src, "review", "at")), {
    cwd, projectDir: join(project.path, "consumer"), commandDir: project.path, command: "jr review at",
  });
  assert.match(run(project.path, src, "tools", "read", "--help"), /标准输入/);
  assert.deepEqual(JSON.parse(run(cwd, src, "review", "read", "data.json", "--profile", "work")),
    { manifest: payload, profile: "work" });
  assert.deepEqual(JSON.parse(run(cwd, src, "review", "echo", "data.json")), { text: "data.json" });
  verify(project.path, "jr tools", "jr", src, "tools");

  // 通过别名调用源码命令：同一依赖中未选中的动作可以尚未实现。
  const next = (actions: string) => put("dep/jr.yaml", `plugins: {inner: ./action.mjs#run}
defs: {internal: {call: $inner}}
exports: {cli: {wrapped: $process}, actions: {${actions}}}`);
  await next("process: ./action.mjs#run, pending: ./missing.mjs");
  assert.equal(fromPack(consumer, src, "quick", "x", "--run").trim(), "dep:x:true");

  // 同一目标换成组合后，仍能在声明处调用私有动作。
  await next("process: {module: ./process.yaml}");
  await put("dep/process.yaml", "run: {$inner: {file: wrapped, run: true}}");
  assert.equal(fromPack(consumer, src, "quick", "x").trim(), "dep:wrapped:true");
}
verify(temp.path, "node tools.mjs", undefined, standalone);
assert.deepEqual(JSON.parse(run(temp.path, standalone, "where")),
  { cwd: temp.path, command: "node tools.mjs where", projectDir: null, commandDir: null });
const piped = spawnSync(process.execPath, [standalone, "read", "-", "--profile", "work"], {
  cwd: temp.path, env, windowsHide: true, encoding: "utf8", input: JSON.stringify(payload), timeout: 45_000,
});
if (piped.error) throw piped.error;
assert.equal(piped.status, 0, piped.stderr);
assert.deepEqual(JSON.parse(piped.stdout), { manifest: payload, profile: "work" });
assert.deepEqual(helpExamples(execute("tools", temp.path, standalone, "--help")),
  ["tools models list abc", { file: "{name} {cli}", run: true }]);
console.log("结构化 CLI：源码与安装依赖别名帮助一致、函数、依赖动作、组合请求、二次构建与独立运行通过");
