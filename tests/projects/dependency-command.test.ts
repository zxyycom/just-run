import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { runEnvironment } from "../../plugins/launcher/start.ts";
import { pluginInfo, pluginList, projectRun } from "../../plugins/manager/index.ts";
import { commandTree, runStructuredCommand } from "../../plugins/project/loader.ts";
import { readProjectDefinition } from "../../plugins/project/manifest.ts";
import { helpExamples } from "../support/help.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

const book = resolve(import.meta.dirname, "../../examples/command-tree/jr.yaml");

// 参数矩阵共用真实根树，进程退出码及自定义环境切换再从源码入口复验。
async function manager(t: TestContext) {
  const dir = await projectWorkspace(t);
  const previous = process.cwd();
  dir.cleanup.defer(() => process.chdir(previous));
  process.chdir(dir.path);
  const host = await readProjectDefinition(resolve(import.meta.dirname, "../../jr.yaml"));
  const tree = await commandTree(host, "global-jr");
  const start = Object.assign((args: string[]) => runStructuredCommand(tree, args), { defaultCli: host.defaultCli });
  async function cli(status: number, ...args: string[]) {
    const { exitCode, stdout, stderr } = await runEnvironment(args, "global", start);
    assert.equal(exitCode, status, stderr);
    assert.equal(status ? stdout : stderr, "");
    return status ? stderr : stdout;
  }
  return { ...dir, cli };
}

function globalCli(cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, [sourceLauncher, ...args], {
    cwd, encoding: "utf8", stdio: "pipe", timeout: 15_000, windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: process.env.JR_HOME, JR_INVOKED_AS: "global-jr" },
  });
}

test("project run 按直接别名选择项目；不指定项目仍用全局，指定错误不回退", async t => {
  const { cli, put } = await manager(t);
  await put("home/jr.yaml", { plugins: { book: "../global/jr.yaml" } });
  const echo = { call: "./global.mjs", argv: true };
  await put("global/jr.yaml", { exports: { cli: { notes: echo, other: echo } } });
  await put("global/global.mjs", 'export default () => "global";');
  await put("jr.yaml", { plugins: { book, unrelated: "./missing.yaml" } });
  await put("sub/file", "");
  await put("empty/jr.yaml", {});
  const run = (status: number, ...args: string[]) => cli(status, "project", "run", ...args);
  const count = ["book", "notes", "count", "  Notes  "];
  assert.equal(await run(0, ...count), "global");
  assert.deepEqual(helpExamples(await run(0, "--help=cli")), [
    'global-jr project run --project . book notes count "  Notes  "',
    "global-jr project run --project . --version 2.0.0 marker stamp hello",
  ]);
  assert.equal(await run(0, "--project", ".", ...count), "5\n");
  assert.deepEqual(helpExamples(await run(0, "--project", ".", "book", "notes", "count", "--help=cli")), [
    'global-jr project run --project . book notes count "Quick start"',
    'global-jr project run --project . book notes count "  Notes  "',
  ]);
  assert.match(await run(2, "--project", ".", "book", "notes", "count"), /count <text>/);
  assert.match(await run(1, "--project", "sub", ...count), /--project.*jr\.yaml/);
  assert.match(await run(1, "--project", "empty", ...count), /找不到项目依赖.*book/);
  assert.match(await run(1, "--project", ".", "book", "other"), /找不到公开命令.*other/);
  const notes = JSON.parse(await cli(0, "plugin", "info", "notes", "--alias", "book", "--project", "."));
  assert.partialDeepStrictEqual(notes, {
    alias: "book", name: "notes", directory: dirname(book), invocation: "jr notes", examples: ['jr notes count "Quick start"'],
  });
});

test("显式使用方的 runtime 不兼容时，不能加载或执行依赖命令", async t => {
  const { cli, put, file } = await manager(t);
  const plugins = { book: "../tool/jr.yaml" };
  await put("app/jr.yaml", { runtime: "9.9.9", plugins });
  await put("tool/jr.yaml", { exports: { cli: { show: { call: "./show.mjs" } } } });
  await put("tool/show.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default () => "ok";`);
  const args = ["project", "run", "--project", "app", "book", "show"];
  assert.match(await cli(1, ...args), /app[/\\]jr\.yaml runtime.*9\.9\.9/);
  assert(!existsSync(file("tool/loaded")));
  await put("app/jr.yaml", { plugins });
  assert.equal(await cli(0, ...args), "ok");
  assert(existsSync(file("tool/loaded")));
});

test("传给命令的使用方目录不切换管理命令的默认查询环境", async t => {
  const { cli, put } = await manager(t);
  await put("home/jr.yaml", { plugins: { book } });
  await put("app/jr.yaml", { plugins: { manager: resolve(import.meta.dirname, "../../plugins/manager/jr.yaml") } });
  const query = ["project", "run", "--project", "app", "manager", "project", "list"];
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, ...query)), [{ alias: "book" }]);
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, ...query, "--project", "app")), [{ alias: "manager" }]);
});

test("默认命令也按公开名调用，保留首个位置参数后的原文、调用目录与终端结果", async t => {
  const { path, file, put } = await projectWorkspace(t);
  await put("my app/jr.yaml", { plugins: { book: "../tool/jr.yaml" }, exports: {} });
  await put("tool/jr.yaml", {
    defaultCli: "relay", exports: { cli: { relay: { argv: true, call: "./relay.mjs", output: "terminal" } } },
  });
  await put("tool/relay.mjs", `export default ({args}, {cli: {cwd, projectDir, commandDir, command}}) => ({
    stdout: JSON.stringify({args, cwd, projectDir, commandDir, command}), stderr: "diagnostic", exitCode: 23,
  });`);
  const args = ["--project", "other", "--version", "raw", "--help", "--", "", "  Notes  ", "-1", "--source"];
  assert.throws(() => globalCli(path, "project", "run", "--project", "my app", "book", "relay", ...args), {
    status: 23, stderr: "diagnostic", stdout: JSON.stringify({
      args, cwd: path, projectDir: file("my app"), commandDir: file("tool"),
      command: 'global-jr project run --project "my app" book relay',
    }),
  });
  assert.partialDeepStrictEqual(JSON.parse(globalCli(path, "plugin", "info", "relay", "--alias", "book", "--project", "my app")),
    { name: "relay", directory: file("tool"), invocation: "jr", defaultCli: "relay" });
});

test("点名依赖选版只接受显式本地项目和精确版本，不把版本传给提供方的依赖", async t => {
  const { cli, put, path: project } = await manager(t);
  await put("jr.yaml", { plugins: { book }, exports: { cli: { peek: "book#cli/notes" } } });
  await put("home/jr.yaml", { plugins: { book } });
  const version = "1.0.0";
  assert.match(await cli(1, "project", "run", "--version", version, "book", "notes"), /--version.*--project/);
  assert.match(await cli(1, "plugin", "info", "count", "--alias", "book", "--version", version), /--version.*--project/);
  const target = { project, alias: "book" };
  for (const [value, error] of [["book@1.0.0", /精确版本/], ["^1.0.0", /精确版本/], ["9.0.0", /未安装/]] as const) {
    const result = await projectRun({ ...target, version: value, command: "notes", args: ["count", "hello"] });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, error);
    await assert.rejects(pluginInfo({ ...target, version: value, name: "count" }), error);
  }
  assert.equal(await cli(0, "project", "run", "--project", ".", "--version", version, "book", "notes", "count", "hello"), "5\n");
  assert.partialDeepStrictEqual(await pluginInfo({ ...target, version, name: "count" }), { name: "book.count", version });
  assert.partialDeepStrictEqual(await pluginInfo({ project, version: "book@1.0.0", name: "peek" }), { name: "peek" });
  const help = await cli(0, "project", "run", "--project", ".", "--version", version, "book", "notes", "--help");
  assert.deepEqual(helpExamples(help), ['global-jr project run --project . --version 1.0.0 book notes count "Quick start"']);
});

test("默认全局只按原名提供工具命令，自定义全局清单则按自己的公开入口查询", async t => {
  const { path, put } = await projectWorkspace(t);
  await put("home/jr.yaml", { plugins: { book } });
  const list = await pluginList({ global: true });
  assert(Array.isArray(list) && list.length === 1);
  assert.partialDeepStrictEqual(list[0], { name: "notes", kind: "cli" });
  const info = () => JSON.parse(globalCli(path, "plugin", "info", "notes", "--alias", "book"));
  assert.partialDeepStrictEqual(info(), { name: "notes", invocation: "global-jr notes" });
  assert.equal(globalCli(path, "notes", "count", "  Notes  "), "5\n");
  const manager = resolve(import.meta.dirname, "../../plugins/manager/jr.yaml");
  await put("home/jr.yaml", {
    plugins: { book, manager }, exports: { cli: { length: "book#cli/notes", plugin: "manager#cli/plugin" } },
  });
  assert.throws(() => globalCli(path, "notes", "count", "  Notes  "), { status: 1, stderr: /找不到公开命令.*notes/ });
  assert.equal(globalCli(path, "length", "count", "  Notes  "), "5\n");
  assert.partialDeepStrictEqual(info(), { directory: dirname(book), invocation: "jr notes" });
});
