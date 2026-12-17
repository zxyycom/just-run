// node workflows/structured-cli.ts；用临时项目验证源码与单文件命令。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr structured-"));
const root = join(import.meta.dirname, "..");
const src = join(root, "src/cli.ts");
const standalone = join(temp.path, "tools.mjs");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: join(temp.path, "home"),
  HOME: temp.path, USERPROFILE: temp.path, TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path,
};
function execute(as: "global-jr" | undefined, cwd: string, ...args: string[]) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, args, {
    cwd, env: { ...env, JR_INVOKED_AS: as, JR_TEST_MARKER: join(cwd, "loaded") }, encoding: "utf8", windowsHide: true,
  });
  if (error) throw error;
  assert.equal(status, 0, stderr);
  return stdout;
}
const run = execute.bind(null, undefined);
const global = execute.bind(null, "global-jr");

function verify(cwd: string, ...entry: string[]) {
  const marker = join(cwd, "loaded");
  const invoke = (...args: string[]) => run(cwd, ...entry, ...args);
  const help = invoke("--help");
  assert.match(help, /工具箱/);
  assert.match(help, /操作说明：tools\n第二段/);
  assert.match(help, /tools models list abc/);
  assert(!existsSync(marker), "构建和显示帮助不应加载业务模块");
  assert.deepEqual(JSON.parse(invoke("models", "list", "a b")), { model: "a b" });
  assert(existsSync(marker), "实际执行应加载模块");
  assert.equal(invoke("x", "--run").trim(), "dep:x:true");
  assert.match(invoke("other", "--help"), /tools other <file> \[--run\]/);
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
plugins: {lib: ./dep/jr.yaml}
exports:
  actions: {hi: ./hi.mjs}
  cli:
    hi: {call: $hi}
    tools:
      help: |-
        操作说明：{name}
        第二段
      examples: ["{name} models list abc"]
      commands:
        "models list <model>": ./models.ts#list
        "<file> [--run]": $lib.process
        other: lib#cli/wrapped
        hidden: lib#/defs/internal
        "echo <text>": ./echo.yaml
        broken: ./broken.mjs
    quick:
      "<file> [--run]": $lib.process
`);
  await put("models.ts", `import { writeFileSync } from "node:fs";
writeFileSync(process.env.JR_TEST_MARKER!, "");
export function list(input: { model: string }) { return input; }`);
  await put("broken.mjs", 'throw new Error("未选择的分支不应初始化"); export default () => "broken";');
  await put("hi.mjs", 'export default value => typeof value === "string" ? "hello " + value : "hello";');
  await put("echo.yaml", "run: {$input: {}}");
  await mkdir(join(project.path, "consumer"));
  await put("consumer/jr.yaml", "plugins: {pack: ../jr.yaml}");
  const sourceHelp = run(join(project.path, "consumer"), src, "pack.tools", "--help");
  assert.match(sourceHelp, /^用法：pack\.tools /);
  assert.match(sourceHelp, /操作说明：pack\.tools\n第二段/);
  assert.match(sourceHelp, /pack\.tools models list abc/);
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
  assert.equal(run(installed, jr, "pack.tools", "--help"), sourceHelp);
  assert.equal(run(installed, jr, "pack.hi").trim(), "hello");
  const [row] = JSON.parse(global(installed, jr, "run", "pack.hi", "Jin"));
  assert.equal(row.result, "hello Jin");
  assert(!existsSync(join(installed, "loaded")), "已安装命令显示帮助不应加载业务模块");
  await copyFile(join(project.path, "feed/1.0.0/tools.mjs"), standalone);
  verify(project.path, src, "tools");

  // 通过别名调用源码命令：同一依赖中未选中的动作可以尚未实现。
  const consumer = join(project.path, "consumer");
  const next = (actions: string) => put("dep/jr.yaml", `plugins: {inner: ./action.mjs#run}
defs: {internal: {call: $inner}}
exports: {cli: {wrapped: $process}, actions: {${actions}}}`);
  await next("process: ./action.mjs#run, pending: ./missing.mjs");
  assert.equal(run(consumer, src, "pack.quick", "x", "--run").trim(), "dep:x:true");

  // 同一目标换成组合后，仍能在声明处调用私有动作。
  await next("process: {module: ./process.yaml}");
  await put("dep/process.yaml", "run: {$inner: {file: wrapped, run: true}}");
  assert.equal(run(consumer, src, "pack.quick", "x").trim(), "dep:wrapped:true");
}
verify(temp.path, standalone);
console.log("结构化 CLI：源码与安装依赖别名帮助一致、函数、依赖动作、组合请求、二次构建与独立运行通过");
