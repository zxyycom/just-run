import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { commandTargets, describeCommand } from "../../plugins/cli/tree.ts";
import { inspectManifest } from "../../plugins/declarations/manifest.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { helpExamples } from "../support/help.ts";
import { projectWorkspace } from "../support/workspace.ts";

const merged = { $merge: ["pkg#cli", "tools#cli", {
  "extra copy": "pkg#cli/install", one: "pkg#cli/book", two: "pkg#cli/book", hidden: "pkg#/defs/measure",
}] };
const root = {
  plugins: { pkg: "./pkg/jr.yaml", tools: "./tools/jr.yaml" },
  exports: { cli: { jr: { call: "$pkg.invoke", argv: true, commands: merged } } },
};

async function output(entry: Parameters<typeof runStructuredCommand>[0], args: string[], invocation?: string) {
  const result = await runStructuredCommand(entry, args, { invocation });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  return result.stdout;
}

async function mounted(t: TestContext) {
  const dir = await projectWorkspace(t);
  const { put } = dir;
  const file = await put("jr.yaml", root);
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
  await put("pkg/input.json", '{"type":"object","properties":{"target":{"type":"string","minLength":2}}}');
  await put("pkg/local.mjs", `import { writeFileSync } from "node:fs";
writeFileSync(new URL("loaded", import.meta.url), "");
export default ({ target, force }) => target === "bad" ? 42 : "pkg:" + (target ?? "all") + (force ? "!" : "");
export const show = ({ target, upper }) => upper ? target.toUpperCase() : target;
export const count = ({ text }) => text.length;
export const forward = ({ args }) => args;`);
  await put("pkg/echo.yaml", "run: {$inner: {target: from-request}}");
  await put("tools/jr.yaml", `plugins: {inner: ./local.mjs, original: ../pkg/jr.yaml}
exports:
  cli:
    use <target>: $inner
    group:
      commands:
        renamed: original#cli/book
`);
  await put("tools/local.mjs", 'export default ({ target }) => "tools:" + target;');

  const [entry] = await listEntries(file);
  assert(entry.kind === "cli" && entry.tree);
  const run = (...args: string[]) => output(entry, args);
  return { dir, put, file, entry, run };
}

test("静态查看保留跨项目挂载，不要求依赖和模块已经存在", async (t) => {
  const { put } = await projectWorkspace(t);
  const file = await put("jr.yaml", root);
  assert.deepEqual(await inspectManifest(file), root);
});

test("整组和改名挂载用实际路径显示帮助与别名示例，不加载业务模块", async (t) => {
  const { dir, put, run } = await mounted(t);
  const help = await run("--help");
  assert.match(help, /install \[target\]/);
  assert.match(help, /use <target>/);
  const copy = await run("extra", "copy", "--help");
  assert.match(copy, /试用 jr extra copy file/);
  assert.match(copy, /jr extra copy file --force/);
  const show = await run("group", "renamed", "show", "--help");
  assert.match(show, /jr group renamed show <target>/);
  assert.match(show, /jr group renamed show file/);
  const alias = await run("group", "renamed", "s", "--help");
  assert.deepEqual(helpExamples(alias), ["jr group renamed show file", "jr group renamed s second"]);
  const reader = await put("reader.yaml", {
    plugins: { lib: "./pkg/jr.yaml" }, exports: { cli: { browse: "lib#cli/book" } },
  });
  const [book] = await listEntries(reader);
  assert(book?.kind === "cli" && book.tree);
  assert.equal(book.name, "browse");
  const bookHelp = await output(book, ["--help"], "jr browse");
  assert.deepEqual(helpExamples(bookHelp), ["jr browse count abc", "jr browse show file"]);
  assert(!existsSync(join(dir.path, "pkg/loaded")));
});

test("命令定位到声明项目，复用私有动作、组合或原始转发，不泄露作者路径", async (t) => {
  const { dir, entry, run } = await mounted(t);
  for (const name of ["one", "two"]) {
    assert((await run(name, "--help")).includes("试用 jr " + name + " count abc"));
    assert.equal(await run(name, "count", "abcd"), "4\n");
  }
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
  assert.equal((await runStructuredCommand(entry, ["use"])).exitCode, 2);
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

test("外置分组的 module 和 native 子命令无论是否写 commands 都调用片段旁的模块", async t => {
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
  for (const name of ["explicit", "compact"]) {
    assert.deepEqual([await output(tools, [name, "module"]), await output(tools, [name, "native"])],
      ["parts:show", "parts"], name);
  }
});

test("本地增补命令仍能调用合并前的挂载和私有动作", async (t) => {
  const { file, put } = await mounted(t);
  await put("jr.yaml", { ...root, exports: { cli: { kit: {
    $merge: [{ commands: { $merge: ["pkg#cli", "tools#cli"] } }, { commands: { extra: "pkg#cli/book" } }],
  } } } });
  const [kit] = await listEntries(file);
  assert(kit.kind === "cli" && kit.tree);
  assert.equal(await output(kit, ["install"]), "pkg:all");
  assert.equal(await output(kit, ["extra", "count", "abc"]), "3\n");
});

test("拒绝冲突、缺失引用与循环挂载，单独改名的合法引用仍可用", async (t) => {
  const { file, put } = await mounted(t);
  async function reject(commands: unknown, reason: RegExp) {
    await put("jr.yaml", { ...root, exports: { cli: { jr: { commands } } } });
    await assert.rejects(listEntries(file), reason);
  }
  await reject({ $merge: ["pkg#cli", { install: "$other" }] }, /冲突.*install/);
  await reject({ absent: "pkg#cli/missing" }, /找不到命令.*pkg#cli\/missing/);
  await reject({ absent: "pkg#/defs/../local.mjs" }, /引用不存在/);
  await reject({ $merge: ["unknown#cli"] }, /未声明项目依赖.*unknown/);
  await reject({ invalid: { call: "" } }, /call 需要调用目标/);
  await put("jr.yaml", { ...root, exports: { cli: { alias: "pkg#cli/install" } } });
  const [direct] = await listEntries(file);
  assert(direct.kind === "cli" && direct.tree);
  assert.match(await output(direct, ["--help"]), /试用 alias file/);
  await put("pkg/jr.yaml", "plugins: {back: ../jr.yaml}\nexports: {cli: {loop: {commands: {go: back#cli/jr}}}}");
  await reject({ loop: "pkg#cli/loop" }, /循环依赖/);
});

test("笔记片段在原名、整树与改名挂载下都能按帮助示例实际调用", async (t) => {
  const dir = await projectWorkspace(t);
  const { put } = dir;
  const file = dir.file("jr.yaml");
  const notebook = join(dir.path, "notebook");
  await mkdir(notebook);
  for (const part of ["jr.yaml", "text.mjs"]) {
    await copyFile(join(import.meta.dirname, "../../examples/command-tree", part), join(notebook, part));
  }
  await put("jr.yaml", `plugins: {book: ./notebook/jr.yaml}
exports:
  cli:
    docs:
      commands:
        peek: book#cli/notes
        heading: book#/defs/titles
`);
  async function verifyTitles(manifest: string, name: string, paths: string[][]) {
    const cli = (await listEntries(manifest)).find(item => item.kind === "cli" && item.name === name);
    assert(cli?.kind === "cli" && cli.tree);
    const invocation = "jr " + name;
    for (const path of paths) {
      const invoke = (...args: string[]): Promise<string> => output(cli, [...path, ...args], invocation);
      const { description } = describeCommand(cli.tree, name, invocation, path);
      assert.match(description, /空白/);
      const help = await invoke("--help");
      const cliHelp = await invoke("--help=cli");
      for (const text of [help, cliHelp]) {
        assert.equal(text.split(description).length - 1, 1, "帮助应只显示一次该节点的用途");
        assert.doesNotMatch(text, /\{(?:cli|name)\}/);
      }
      assert.deepEqual(helpExamples(help), [{ text: "Quick start", upper: true }]);
      assert.match(help, /--help=cli/);
      assert.deepEqual(helpExamples(cliHelp), [[invocation, ...path, '"Quick start" --upper'].join(" ")]);
      assert.equal(await invoke("Quick start", "--upper"), "QUICK START\n");
    }
  }
  await verifyTitles(join(notebook, "jr.yaml"), "notes", [["title", "format"]]);
  await verifyTitles(file, "docs", [["peek", "title", "format"], ["heading", "format"]]);
});
