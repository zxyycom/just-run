import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { runEnvironment } from "../../plugins/launcher/start.ts";
import { exec, show } from "../../plugins/manager/index.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { withRuntime } from "../../plugins/sources/release.ts";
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
  const host = await readAll(resolve(import.meta.dirname, "../../jr.yaml"));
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
    env: { HOME: cwd, USERPROFILE: cwd, SystemRoot: process.env.SystemRoot, JR_HOME: process.env.JR_HOME, JR_INVOKED_AS: "global-jr" },
  });
}

test("deps、show 和 exec 只展开所需声明，点名坏兄弟及完整检查仍报错", async t => {
  const { cli, put } = await manager(t);
  await put("home/jr.yaml", { settings: "$/defs/noSettings" });
  await put("jr.yaml", { plugins: { book: "./author/jr.yaml" }, exports: { cli: "$/missingConsumer" } });
  await put("author/count.mjs", "export default ({text}) => text.length;");
  const source = await put("author/jr.yaml", {
    name: "notes", version: "1.0.0", defs: { unused: "$/defs/unknown" },
    exports: {
      cli: { "notes <text>": { call: "$count" }, broken: "$/defs/noCommand" },
      actions: { count: { module: "./count.mjs", examples: [{ text: "abc" }] }, broken: "$/defs/noAction" },
    },
  });
  const from = ["--in", ".", "--from", "book"];
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, "deps", "--in", ".")), [
    { alias: "book", name: "notes", version: "1.0.0", source },
  ]);
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, "show", "count", ...from)), {
    alias: "book", kind: "action", name: "book.count", provider: "notes", example: { text: "abc" },
  });
  assert.equal(await cli(0, "exec", ...from, "--", "notes", "Yet"), "3\n");
  assert.match(await cli(1, "show", "broken", "--kind", "action", ...from), /noAction/);
  assert.match(await cli(1, "show", "broken", "--kind", "cli", ...from), /noCommand/);
  assert.match(await cli(1, "exec", ...from, "--", "broken"), /noCommand/);
  assert.match(await cli(1, "inspect", "--in", "author"), /noCommand|noAction/);
});

test("exec 按直接别名选择项目；不指定项目仍用全局，指定错误不回退", async t => {
  const { cli, put } = await manager(t);
  await put("home/jr.yaml", { plugins: { book: "../global/jr.yaml" } });
  const echo = { call: "./global.mjs", argv: true };
  await put("global/jr.yaml", { exports: { cli: { notes: echo, other: echo } } });
  await put("global/global.mjs", 'export default () => "global";');
  await put("jr.yaml", { plugins: { book, unrelated: "./missing.yaml" } });
  await put("sub/file", "");
  await put("empty/jr.yaml", {});
  const run = (status: number, ...args: string[]) => cli(status, "exec", ...args);
  const count = ["--from", "book", "--", "notes", "count", "  Notes  "];
  assert.equal(await run(0, ...count), "global");
  assert.match(await run(2, "--", "notes"), /--from/);
  assert.equal(await run(0, "--in", ".", ...count), "5\n");
  const examples = helpExamples(await run(0, "--in", ".", "--from", "book", "--", "notes", "count", "--help=cli"));
  assert.partialDeepStrictEqual(examples, ['global-jr exec --in . --from book -- notes count "  Notes  "']);
  assert.match(await run(2, "--in", ".", "--from", "book", "--", "notes", "count"), /count <text>/);
  assert.match(await run(1, "--in", "sub", ...count), /--in.*jr\.yaml/);
  assert.match(await run(1, "--in", "empty", ...count), /找不到项目依赖.*book/);
  assert.match(await run(1, "--in", ".", "--from", "book", "--", "other"), /找不到公开命令.*other/);
  const notes: unknown = JSON.parse(await cli(0, "show", "notes", "--from", "book", "--in", "."));
  assert.partialDeepStrictEqual(notes, {
    alias: "book", name: "notes", directory: dirname(book), invocation: "jr notes", examples: ['jr notes count "Quick start"'],
  });
});

test("直接模块不依赖动作表，显式查询损坏的动作表才拒绝", async t => {
  const { cli, put } = await manager(t);
  await put("jr.yaml", { plugins: { book: "./tool/jr.yaml" } });
  await put("tool/jr.yaml", {
    exports: { actions: "$/missingActions", cli: { notes: { call: "./notes.mjs" } } },
  });
  await put("tool/notes.mjs", 'export default () => "notes";');
  const from = ["--in", ".", "--from", "book"];
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, "show", ...from, "--kind", "cli", "notes")), { name: "notes", kind: "cli" });
  assert.equal(await cli(0, "exec", ...from, "--", "notes"), "notes");
  assert.match(await cli(1, "show", ...from, "--kind", "action"), /missingActions/);
});

const observedCommand = `import { writeFileSync } from "node:fs";
  writeFileSync(new URL("loaded", import.meta.url), "");
  export default () => "ok";`;

test("exec 的显式使用方或提供方 runtime 不兼容时，不能加载或执行依赖命令", async t => {
  const { cli, put, file } = await manager(t);
  const plugins = { book: "../tool/jr.yaml" };
  await put("app/jr.yaml", { runtime: "9.9.9", plugins });
  await put("tool/jr.yaml", { runtime: "0.9.7", exports: { cli: {
    show: { call: "./show.mjs", description: "展示书目" }, script: "./show.mjs",
  } } });
  await put("tool/show.mjs", observedCommand);
  const run = (host: string, status: number, ...args: string[]) =>
    withRuntime(host, () => cli(status, "exec", "--in", "app", "--from", "book", "--", ...args));
  assert.match(await run("0.9.7", 0, "show", "--help"), /展示书目/);
  assert.match(await run("0.9.7", 1, "show"), /app[/\\]jr\.yaml runtime.*9\.9\.9.*0\.9\.7/);
  assert(!existsSync(file("tool/loaded")));
  const detail = await cli(0, "show", "show", "--kind", "cli", "--in", "app", "--from", "book");
  assert.partialDeepStrictEqual(JSON.parse(detail), { name: "show", runtime: "0.9.7" });
  for (const command of ["show", "script"]) {
    assert.match(await run("9.9.9", 1, command), /tool[/\\]jr\.yaml runtime.*0\.9\.7.*9\.9\.9/);
    assert(!existsSync(file("tool/loaded")));
  }
  await put("app/jr.yaml", { plugins, runtime: "0.9.7" });
  assert.equal(await run("0.9.7", 0, "show"), "ok");
  assert(existsSync(file("tool/loaded")));
});

test("同一命令树只检查选中的挂载路径，不能跳过转导项目的 runtime", async t => {
  const { path, file, put } = await projectWorkspace(t);
  await put("jr.yaml", { plugins: { tools: "./tools.yaml" } });
  await put("tools.yaml", {
    name: "tools", plugins: { via: "./via.yaml", book: "./book.yaml" },
    exports: { cli: { notes: { commands: {
      direct: "book#cli/read", indirect: "via#cli/forward", fragment: "via#/defs/part",
    } } } },
  });
  await put("via.yaml", {
    runtime: "0.1.0", plugins: { book: "./book.yaml" },
    defs: { part: "book#cli/read" }, exports: { cli: { forward: "book#cli/read" } },
  });
  await put("book.yaml", { name: "book", runtime: "0.9.7", exports: { cli: { read: { call: "./read.mjs" } } } });
  await put("read.mjs", observedCommand);
  const detail = await show({ in: path, from: "tools", name: "notes", path: "indirect" });
  assert.partialDeepStrictEqual(detail, { provider: "tools", declaration: { provider: "book" } });
  assert(detail && typeof detail === "object" && !("runtime" in detail), "挂载路径的要求不能变成本层的要求");
  const run = (host: string, route: string) => withRuntime(host, () =>
    exec({ in: path, from: "tools", command: "notes", args: [route] }));
  const viaConflict = /via\.yaml runtime.*0\.1\.0.*0\.9\.7/;
  for (const [host, route, reason] of [
    ["0.9.7", "indirect", viaConflict],
    ["0.9.7", "fragment", viaConflict],
    ["0.1.0", "indirect", /book\.yaml runtime.*0\.9\.7.*0\.1\.0/],
  ] as const) {
    const result = await run(host, route);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
    assert(!existsSync(file("loaded")));
  }
  assert.deepEqual(await run("0.9.7", "direct"), { exitCode: 0, stdout: "ok", stderr: "" });
  assert(existsSync(file("loaded")));
});

test("传给命令的使用方目录不切换管理命令的默认查询环境", async t => {
  const { cli, put } = await manager(t);
  await put("home/jr.yaml", { plugins: { book } });
  await put("app/jr.yaml", { plugins: { manager: resolve(import.meta.dirname, "../../plugins/manager/jr.yaml") } });
  const query = ["exec", "--in", "app", "--from", "manager", "--", "deps"];
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, ...query)), [{ alias: "book" }]);
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, ...query, "--in", "app")), [{ alias: "manager" }]);
});

test("exec 选版后按公开名调用默认命令，保留原始参数、目录与终端结果", async t => {
  const { path, file, put, cli } = await manager(t);
  await put("my app/jr.yaml", { plugins: { book: "../tool/jr.yaml" } });
  await put("tool/jr.yaml", {
    version: "1.0.0", defaultCli: "relay",
    exports: { cli: { relay: { argv: true, call: "./relay.mjs", output: "terminal" } } },
  });
  await put("tool/relay.mjs", `export default ({args}, {cli: {cwd, consumerDir, commandDir, command}}) => ({
    stdout: JSON.stringify({args, cwd, consumerDir, commandDir, command}), stderr: "diagnostic", exitCode: 23,
  });`);
  const args = ["--in", "other", "--from", "untouched", "--version", "raw", "--help", "--", "", "  Notes  ", "-1", "--source"];
  assert.throws(() => globalCli(path, "exec", "--in", "my app", "--version", "1.0.0", "--from", "book", "--", "relay", ...args), {
    status: 23, stderr: "diagnostic", stdout: JSON.stringify({
      args, cwd: path, consumerDir: file("my app"), commandDir: file("tool"),
      command: 'global-jr exec --in "my app" --version 1.0.0 --from book -- relay',
    }),
  });
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, "show", "relay", "--from", "book", "--in", "my app")),
    { name: "relay", directory: file("tool"), invocation: "jr", defaultCli: "relay" });
});

test("点名依赖选版只接受显式本地项目和精确版本，调用和查询都按所选版本分派", async t => {
  const { cli, put, path: project } = await manager(t);
  await put("jr.yaml", { plugins: { book }, exports: { cli: { peek: "book#cli/notes" } } });
  await put("home/jr.yaml", { plugins: { book } });
  const version = "1.0.0";
  assert.match(await cli(1, "exec", "--version", version, "--from", "book", "--", "notes"), /--version.*--in/);
  assert.match(await cli(1, "show", "count", "--from", "book", "--version", version), /--version.*--in/);
  const target = { in: project, from: "book" };
  const count = (code: number, value: string) =>
    cli(code, "exec", "--in", ".", "--version", value, "--from", "book", "--", "notes", "count", "hello");
  assert.match(await count(1, "book@1.0.0"), /精确版本/);
  assert.match(await count(1, "9.0.0"), /未安装/);
  await assert.rejects(show({ ...target, version: "^1.0.0", name: "count" }), /精确版本/);
  await assert.rejects(show({ ...target, version: "9.0.0", name: "count" }), /未安装/);
  assert.equal(await count(0, version), "5\n");
  assert.partialDeepStrictEqual(await show({ ...target, version, name: "count" }), { name: "book.count", version });
  assert.partialDeepStrictEqual(await show({ in: project, version: "book@1.0.0", name: "peek" }), { name: "peek" });
  const help = await cli(0, "exec", "--in", ".", "--version", version, "--from", "book", "--", "notes", "--help");
  assert.partialDeepStrictEqual(helpExamples(help), ['global-jr exec --in . --version 1.0.0 --from book -- notes count "Quick start"']);
});

test("默认全局只按原名提供工具命令，自定义全局清单则按自己的公开入口查询", async t => {
  const { path, put, cli } = await manager(t);
  await put("home/jr.yaml", { plugins: { book } });
  const list = await show({ global: true });
  assert(Array.isArray(list) && list.length === 1);
  assert.partialDeepStrictEqual(list[0], { name: "notes", kind: "cli" });
  const info = ["show", "notes", "--from", "book"];
  assert.partialDeepStrictEqual(JSON.parse(globalCli(path, ...info)), { name: "notes", invocation: "global-jr notes" });
  assert.equal(await cli(0, "notes", "count", "  Notes  "), "5\n");
  await put("home/jr.yaml", {
    plugins: { book, manager: resolve(import.meta.dirname, "../../plugins/manager/jr.yaml") },
    exports: { cli: { length: "book#cli/notes", show: "manager#cli/show" } },
  });
  assert.throws(() => globalCli(path, "notes", "count", "  Notes  "), { status: 1, stdout: "", stderr: /找不到公开命令.*notes/ });
  assert.equal(await cli(0, "length", "count", "  Notes  "), "5\n");
  assert.partialDeepStrictEqual(JSON.parse(await cli(0, ...info)), { directory: dirname(book), invocation: "jr notes" });
});
