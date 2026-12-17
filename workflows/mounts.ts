// node workflows/mounts.ts；使用临时源码项目，不访问项目源。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandTargets } from "../plugins/cli/tree.ts";
import { inspectProject } from "../src/manifest.ts";
import { listProject, runStructuredCommand } from "../src/project.ts";
import { helpExamples } from "./support/help.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr mounts-"));
process.env.JR_HOME = join(dir.path, "home");
const file = join(dir.path, "jr.yaml");
const put = (path: string, data: string) => writeFile(join(dir.path, path), data);
const merged = { $merge: ["pkg#cli", "tools#cli", {
  "extra copy": "pkg#cli/install", one: "pkg#cli/book", two: "pkg#cli/book", hidden: "pkg#/defs/measure",
}] };
const root = {
  plugins: { pkg: "./pkg/jr.yaml", tools: "./tools/jr.yaml" },
  exports: { cli: { jr: { call: "$pkg.invoke", argv: true, commands: merged } } },
};
await put("jr.yaml", JSON.stringify(root));
// 静态查看不解析跨项目引用；此时依赖清单、模块和 Schema 都不存在。
assert.deepEqual(await inspectProject(file), root);
await mkdir(join(dir.path, "pkg"));
await mkdir(join(dir.path, "tools"));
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

const [entry] = await listProject(file);
assert(entry.kind === "cli" && entry.tree);
const run = (...args: string[]) => runStructuredCommand(entry, args);
const help = (await run("--help")).stdout;
assert.match(help, /install \[target\]/);
assert.match(help, /use <target>/);
const copy = (await run("extra", "copy", "--help")).stdout;
assert.match(copy, /试用 jr extra copy file/);
assert.match(copy, /jr extra copy file --force/);
const show = (await run("group", "renamed", "show", "--help")).stdout;
assert.match(show, /jr group renamed show <target>/);
assert.match(show, /jr group renamed show file/);
const alias = await run("group", "renamed", "s", "--help");
assert.equal(alias.exitCode, 0, alias.stderr);
assert.deepEqual(helpExamples(alias.stdout), ["jr group renamed show file", "jr group renamed s second"]);
await put("reader.yaml", "plugins: {lib: ./pkg/jr.yaml}");
const book = (await listProject(join(dir.path, "reader.yaml"))).find(item => item.name === "lib.book");
assert(book?.kind === "cli" && book.tree);
const bookHelp = await runStructuredCommand(book, ["--help"], { invocation: "jr lib.book" });
assert.equal(bookHelp.exitCode, 0, bookHelp.stderr);
assert.deepEqual(helpExamples(bookHelp.stdout), ["jr lib.book count abc", "jr lib.book show file"]);
assert(!existsSync(join(dir.path, "pkg/loaded")));
for (const name of ["one", "two"]) {
  assert((await run(name, "--help")).stdout.includes("试用 jr " + name + " count abc"));
  assert.equal((await run(name, "count", "abcd")).stdout, "4\n");
}
assert.match((await run("hidden", "--help")).stdout, /运行 jr hidden abc/);
assert.equal((await run("hidden", "abc")).stdout, "3\n");

// 构建侧看到的每个调用键都能定位到声明处；树本身不携带作者绝对路径。
const bindings = commandTargets(entry.tree).map(key => entry.targets.get(key));
assert(bindings.every(Boolean));
assert(bindings.some(item => item?.manifest === join(dir.path, "pkg/jr.yaml") &&
  item.target === "./local.mjs#show" && item.alias === "tools" && item.version === "1.2.3"));
assert(!JSON.stringify(entry.tree).includes(JSON.stringify(dir.path).slice(1, -1)));
assert.equal((await run("install")).stdout, "pkg:all");
assert.equal((await run("extra", "copy", "file", "--force")).stdout, "pkg:file!");
assert.equal((await run("use", "file")).stdout, "tools:file");
assert.equal((await run("use")).exitCode, 2);
assert.equal((await run("group", "renamed", "s", "file", "--upper")).stdout, "FILE");
assert.equal((await run("group", "renamed", "echo")).stdout, "pkg:from-request");
assert.deepEqual(JSON.parse((await run("other", "--help")).stdout), ["other", "--help"]);

// 本地增补命令时保留要等依赖选定后才展开的命令表，含原项目的私有绑定。
await put("jr.yaml", JSON.stringify({ ...root, exports: { cli: { kit: {
  $merge: [{ commands: { $merge: ["pkg#cli", "tools#cli"] } }, { commands: { extra: "pkg#cli/book" } }],
} } } }));
const [kit] = await listProject(file);
assert(kit.kind === "cli" && kit.tree);
assert.equal((await runStructuredCommand(kit, ["install"])).stdout, "pkg:all");
assert.equal((await runStructuredCommand(kit, ["extra", "count", "abc"])).stdout, "3\n");
for (const [input, reason] of [["x", "schema"], ["bad", "resultSchema"]]) {
  const result = await run("install", input);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, new RegExp(reason + " 校验失败"));
}

async function reject(commands: unknown, reason: RegExp) {
  await put("jr.yaml", JSON.stringify({ ...root, exports: { cli: { jr: { commands } } } }));
  await assert.rejects(listProject(file), reason);
}
await reject({ $merge: ["pkg#cli", { install: "$other" }] }, /冲突.*install/);
await reject({ absent: "pkg#cli/missing" }, /找不到命令.*pkg#cli\/missing/);
await reject({ absent: "pkg#/defs/../local.mjs" }, /引用不存在/);
await reject({ $merge: ["unknown#cli"] }, /未声明项目依赖.*unknown/);
await reject({ invalid: { call: "" } }, /call 需要调用目标/);
await put("jr.yaml", JSON.stringify({ ...root, exports: { cli: { alias: "pkg#cli/install" } } }));
const [direct] = await listProject(file);
assert(direct.kind === "cli" && direct.tree);
assert.match((await runStructuredCommand(direct, ["--help"])).stdout, /试用 alias file/);
await put("pkg/jr.yaml", "plugins: {back: ../jr.yaml}\nexports: {cli: {loop: {commands: {go: back#cli/jr}}}}");
await reject({ loop: "pkg#cli/loop" }, /循环依赖/);

// 同一份笔记片段用于原项目、整树挂载和改名挂载。核对完整示例，并按其中的参数实际调用。
const notebook = join(dir.path, "notebook");
await mkdir(notebook);
for (const part of ["jr.yaml", "text.mjs"]) {
  await copyFile(join(import.meta.dirname, "../examples/command-tree", part), join(notebook, part));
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
  const cli = (await listProject(manifest)).find(item => item.kind === "cli" && item.name === name);
  assert(cli?.kind === "cli" && cli.tree);
  const invocation = "jr " + name;
  for (const path of paths) {
    const invoke = (...args: string[]): ReturnType<typeof runStructuredCommand> =>
      runStructuredCommand(cli, [...path, ...args], { invocation });
    const help = await invoke("--help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.deepEqual(helpExamples(help.stdout), [{ text: "Quick start", upper: true }]);
    assert.match(help.stdout, /--help=cli/);
    const rendered = await invoke("--help=cli");
    assert.equal(rendered.exitCode, 0, rendered.stderr);
    assert.deepEqual(helpExamples(rendered.stdout), [[invocation, ...path, '"Quick start" --upper'].join(" ")]);
    assert.deepEqual(await invoke("Quick start", "--upper"), { stdout: "QUICK START\n", stderr: "", exitCode: 0 });
  }
}
await verifyTitles(join(notebook, "jr.yaml"), "notes", [["title", "format"]]);
await verifyTitles(file, "docs", [["peek", "title", "format"], ["heading", "format"]]);

console.log("命令挂载：整组签名、嵌套改名、帮助、绑定来源、私有动作与约束、冲突及循环通过");
