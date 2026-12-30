import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { commandTargets, describeCommand } from "../../plugins/cli/tree.ts";
import { inspectManifest } from "../../plugins/declarations/manifest.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { helpExamples } from "../support/help.ts";
import { projectWorkspace } from "../support/workspace.ts";

const plugins = { pkg: "./pkg/jr.yaml", tools: "./tools/jr.yaml" };
const groups = { $merge: ["pkg#cli", "tools#cli"] };

async function output(entry: Parameters<typeof runStructuredCommand>[0], args: string[], invocation?: string) {
  const result = await runStructuredCommand(entry, args, { invocation });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

async function mounted(t: TestContext) {
  const dir = await projectWorkspace(t);
  const { put } = dir;
  const jr = { $merge: [
    { call: "$pkg.invoke", argv: true, commands: groups },
    { commands: { "extra copy": "pkg#cli/install", one: "pkg#cli/book", two: "pkg#cli/book", hidden: "pkg#/defs/measure" } },
  ] };
  const file = await put("jr.yaml", { plugins, exports: { cli: { jr } } });
  await put("pkg/jr.yaml", `version: 1.2.3
defs:
  measure:
    help: "运行 {name} abc"
    commands: {"<text>": $count}
plugins:
  count: ./local.mjs#count
  inner: {module: ./local.mjs, schema: ./input.json, resultSchema: {type: string}}
exports:
  actions: {invoke: ./local.mjs#forward}
  cli:
    install [target]:
      call: $inner
      help: "试用 {name} file"
      options: {force: boolean}
      examples: ["install file --force"]
    book:
      help: "试用 {name} count abc"
      examples: ["{cli} count abc", "{cli} show file"]
      options: {upper: boolean}
      commands:
        "count <text>": $count
        "show <target>": {call: ./local.mjs#show, alias: s, examples: ["show file", "{cli} second"]}
        echo: ./echo.yaml
`);
  await put("pkg/local.mjs", `import { writeFileSync } from "node:fs";
writeFileSync(new URL("loaded", import.meta.url), "");
export default ({ target, force }) => target === "bad" ? 42 : "pkg:" + (target ?? "all") + (force ? "!" : "");
export const show = ({ target, upper }) => upper ? target.toUpperCase() : target;
export const count = ({ text }) => text.length;
export const forward = ({ args }) => args;`);
  await put("tools/jr.yaml", `plugins: {inner: ./local.mjs, original: ../pkg/jr.yaml}
exports:
  cli:
    use <target>: $inner
    group:
      commands:
        renamed: original#cli/book
`);

  const [entry] = await listEntries(file);
  assert(entry.kind === "cli" && entry.tree);
  const run = (...args: string[]) => output(entry, args);
  return { dir, entry, run };
}

test("静态查看保留跨项目挂载，不要求依赖和模块已经存在", async (t) => {
  const { put } = await projectWorkspace(t);
  const root = { plugins, exports: { cli: { jr: { commands: groups } } } };
  const file = await put("jr.yaml", root);
  assert.deepEqual(await inspectManifest(file), root);
});

test("整组和改名挂载用实际路径显示帮助与别名示例，不加载业务模块", async (t) => {
  const { dir, run } = await mounted(t);
  const help = await run("--help");
  assert.match(help, /install \[target\]/);
  assert.match(help, /use <target>/);
  const copy = await run("extra", "copy", "--help");
  assert.match(copy, /试用 jr extra copy file/);
  assert.match(copy, /jr extra copy file --force/);
  const alias = await run("group", "renamed", "s", "--help");
  assert.deepEqual(helpExamples(alias), ["jr group renamed show file", "jr group renamed s second"]);
  const reader = await dir.put("reader.yaml", {
    plugins: { lib: "./pkg/jr.yaml" }, exports: { cli: { browse: "lib#cli/book" } },
  });
  const [book] = await listEntries(reader);
  assert(book?.kind === "cli" && book.tree);
  assert.equal(book.name, "browse");
  const bookHelp = await output(book, ["--help"], "jr browse");
  assert.deepEqual(helpExamples(bookHelp), ["jr browse count abc", "jr browse show file"]);
  assert(!existsSync(dir.file("pkg/loaded")));
});

test("横向增补仍按声明项目调用私有动作、组合和原始转发，不泄露作者路径", async t => {
  const { dir, entry, run } = await mounted(t);
  await dir.put("pkg/input.json", { type: "object", properties: { target: { type: "string", minLength: 2 } } });
  await dir.put("pkg/echo.yaml", "run: {$inner: {target: from-request}}");
  await dir.put("tools/local.mjs", 'export default ({ target }) => "tools:" + target;');
  for (const name of ["one", "two"]) {
    assert((await run(name, "--help")).includes("试用 jr " + name + " count abc"));
  }
  assert.equal(await run("one", "count", "abcd"), "4\n");
  assert(existsSync(dir.file("pkg/loaded")));
  assert.match(await run("hidden", "--help"), /运行 jr hidden abc/);
  assert.equal(await run("hidden", "abc"), "3\n");

  // 构建侧看到的每个调用键都能定位到声明处；树本身不携带作者绝对路径。
  const bindings = commandTargets(entry.tree).map(key => entry.targets.get(key));
  assert(bindings.every(Boolean));
  assert(bindings.some(item => item?.manifest === join(dir.path, "pkg/jr.yaml") &&
    item.target === "./local.mjs#show" && item.alias === "tools" && item.version === "1.2.3"));
  assert(!JSON.stringify(entry.tree).includes(JSON.stringify(dir.path).slice(1, -1)));
  assert.equal(await run("install"), "pkg:all");
  assert.equal(await run("extra", "copy", "file", "--force"), "pkg:file!");
  assert.equal(await run("use", "file"), "tools:file");
  assert.equal(await run("group", "renamed", "s", "file", "--upper"), "FILE");
  assert.equal(await run("group", "renamed", "echo"), "pkg:from-request");
  assert.deepEqual(JSON.parse(await run("other", "--help")), ["other", "--help"]);
  for (const [input, reason] of [["x", "schema"], ["bad", "resultSchema"]]) {
    const result = await runStructuredCommand(entry, ["install", input]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, new RegExp(reason + " 校验失败"));
  }
});

test("外置简写组的 module、native 子命令和显式组都从片段旁加载模块", async t => {
  const { put } = await projectWorkspace(t);
  await put("read.mjs", 'export default () => "root"; export const show = () => "root:show";');
  await put("parts/read.mjs", 'export default () => "parts"; export const show = () => "parts:show";');
  const group = { module: { call: "./read.mjs#show" }, native: "./read.mjs" };
  await put("parts/menu.yaml", { compact: group, explicit: { commands: group } });
  const file = await put("jr.yaml", { exports: { cli: { tools: { commands: {
    compact: "./parts/menu.yaml#/compact", explicit: "./parts/menu.yaml#/explicit",
  } } } } });
  const [tools] = await listEntries(file, undefined, "tools", "cli");
  assert(tools.kind === "cli" && tools.tree);
  assert.equal(await output(tools, ["compact", "module"]), "parts:show");
  assert.equal(await output(tools, ["compact", "native"]), "parts");
  assert.equal(await output(tools, ["explicit", "native"]), "parts");
});

test("拒绝冲突、缺失引用与循环挂载", async t => {
  const { put } = await projectWorkspace(t);
  await put("pkg/jr.yaml", { exports: { cli: { install: { call: "./run.mjs" } } } });
  async function reject(commands: unknown, reason: RegExp) {
    const file = await put("jr.yaml", { plugins: { pkg: "./pkg/jr.yaml" }, exports: { cli: { jr: { commands } } } });
    await assert.rejects(listEntries(file), reason);
  }
  await reject({ $merge: ["pkg#cli", { install: "$other" }] }, /冲突.*install/);
  await reject({ absent: "pkg#cli/missing" }, /找不到命令.*pkg#cli\/missing/);
  await reject({ absent: "pkg#/defs/../local.mjs" }, /引用不存在/);
  await reject({ $merge: ["unknown#cli"] }, /未声明项目依赖.*unknown/);
  await reject({ invalid: { call: "" } }, /call 需要调用目标/);
  await put("pkg/jr.yaml", "plugins: {back: ../jr.yaml}\nexports: {cli: {loop: {commands: {go: back#cli/jr}}}}");
  await reject({ loop: "pkg#cli/loop" }, /循环依赖/);
});

test("按改名挂载的笔记片段展示结构化示例和可调用的命令行", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("jr.yaml", {
    plugins: { book: join(import.meta.dirname, "../../examples/command-tree/jr.yaml") },
    exports: { cli: { docs: { commands: { heading: "book#/defs/titles" } } } },
  });
  const [cli] = await listEntries(file);
  assert(cli.kind === "cli" && cli.tree);
  const path = ["heading", "format"];
  const { description } = describeCommand(cli.tree, "docs", "jr docs", path);
  assert.match(description, /空白/);
  const help = await output(cli, [...path, "--help"], "jr docs");
  const cliHelp = await output(cli, [...path, "--help=cli"], "jr docs");
  for (const text of [help, cliHelp]) {
    assert.equal(text.split(description).length - 1, 1, "帮助应只显示一次该节点的用途");
    assert.doesNotMatch(text, /\{(?:cli|name)\}/);
  }
  assert.deepEqual(helpExamples(help), [{ text: "Quick start", upper: true }]);
  assert.match(help, /--help=cli/);
  assert.deepEqual(helpExamples(cliHelp), ['jr docs heading format "Quick start" --upper']);
  assert.equal(await output(cli, [...path, "Quick start", "--upper"], "jr docs"), "QUICK START\n");
});
