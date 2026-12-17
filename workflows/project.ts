// 在仓库根目录运行：node workflows/project.ts
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { listProject, loadProject, runComposition } from "../src/project.ts";

await using tmp = await mkdtempDisposable(join(tmpdir(), "jr project-"));
process.env.JR_HOME = join(tmp.path, "home");
async function put(name: string, content: string) {
  const file = join(tmp.path, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}
async function cli(dir: string, ...args: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args],
    { cwd: join(tmp.path, dir), timeout: 15000 });
  return JSON.parse(stdout);
}

const author = await put("author/jr.yaml", `name: stamp
version: 1.0.0
description: 标记输入
plugins:
  trace: {module: ./impl.mjs#trace, slots: [/before, /inside, /after]}
devPlugins:
  buildOnly: ./impl.mjs
commands: {audit: ./audit.yaml}
exports:
  actions:
    mark: {module: ./impl.mjs, example: 'run: {$mark: hello}'}
    outer: ./outer.yaml
    inner: ./inner.yaml
`);
await put("author/audit.yaml", "run: {$buildOnly: audit}");
await put("author/impl.mjs", `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./loaded", import.meta.url), "");
export default value => ({v: 1, value});
const ready = Promise.withResolvers();
let count = 0;
export async function trace({before, inside, after}, ctx) {
  const first = await ctx.get(before);
  if (++count === 2) ready.resolve();
  await ready.promise;
  return [first, await ctx.call(inside), await ctx.get(after)];
}`);
await put("author/inner.yaml", "run: {$input: {}}");
await put("author/outer.yaml", "run: {$trace: {before: {$input: {}}, inside: {$inner: middle}, after: {$input: {}}}}");
const consumer = await put("app/jr.yaml", "plugins: {marker: ../author/jr.yaml}");
await put("jr.yaml", "plugins: {wrong: ./missing.mjs}");
await put("app/sub/request.yaml", "run: {$marker.mark: hello}");

const mark = await cli("app/sub", "plugin", "info", "marker.mark");
assert.deepEqual([mark.project, mark.version, mark.description], ["stamp", "1.0.0", "标记输入"]);
assert.equal(mark.example, "run: {$mark: hello}", "未声明占位符的示例应原样保留");
const loaded = join(tmp.path, "author", "loaded");
assert(!existsSync(loaded), "发现不应加载模块");
const [preview] = await cli("app/sub", "preview", "request.yaml");
assert.deepEqual([preview.action, preview.input], ["marker.mark", "hello"]);
assert(existsSync(loaded), "受信预览应加载模块");
assert.deepEqual(await cli("app/sub", "run", "request.yaml"), [{ id: "default", result: { v: 1, value: "hello" } }]);

const { registry } = await loadProject(consumer);
assert(!registry.has("marker.trace") && !registry.has("marker.buildOnly"));
assert(!(await loadProject(author)).registry.has("buildOnly"));
assert.deepEqual(await cli("author", "audit"), { v: 1, value: "audit" });
const pair = await put("app/pair.yaml", `tasks:
  - {id: a, run: {$marker.outer: left}}
  - {id: b, run: {$marker.outer: right}}`);
assert.deepEqual(await runComposition(pair, null, registry), [
  { id: "a", result: ["left", "middle", "left"] },
  { id: "b", result: ["right", "middle", "right"] },
]);
assert(!registry.has("input"));
console.log("离线发现、最近清单、受信预览、私有作用域和交错取参通过");

await put("mdpeek/jr.yaml", await readFile(join(import.meta.dirname, "../examples/mdpeek/jr.yaml"), "utf8"));
await put("library/jr.yaml", "plugins: {notes: ../mdpeek/jr.yaml}");
await put("app/jr.yaml", "plugins: {books: ../library/jr.yaml}");
const probe = await cli("library", "plugin", "info", "notes.probe");
assert.equal(probe.example, "run: {$notes.probe: {source: {file: a.md, depth: 1}}}");
const examples = new Map<string, string>();
for (const { name, example } of await cli("app", "plugin", "list")) examples.set(name, example);
assert.equal(examples.get("books.notes.mdpeek"), "jr books.notes.mdpeek a.md --probe 1");
assert.equal(examples.get("books.notes.probe"), "run: {$books.notes.probe: {source: {file: a.md, depth: 1}}}");
console.log("命令与动作示例按依赖别名和嵌套全名展示通过");

await put("math/math.mjs", "export const add = ({a,b}) => a+b, subtract = ({a,b}) => a-b;");
await put("math/jr.yaml", "exports: {actions: {add: ./math.mjs#add, subtract: ./math.mjs#subtract}}");
await put("app/jr.yaml", "plugins: {calc: ../math/jr.yaml}");
await put("app/sub/math.yaml", `tasks:
  - {id: sum, run: {$calc.add: {a: 7, b: 2}}}
  - {id: diff, run: {$calc.subtract: {a: 7, b: 2}}}`);
assert.deepEqual(await cli("app/sub", "run", "math.yaml"), [{ id: "sum", result: 9 }, { id: "diff", result: 5 }]);
await put("math/jr.yaml", "exports: {actions: {subtract: ./math.mjs#missing}}");
await assert.rejects(loadProject(consumer), /math\.mjs.*missing/);
console.log("同模块具名导出与缺失函数定位通过");

await put("left/jr.yaml", "plugins: {member: ../author/jr.yaml}");
await put("right/jr.yaml", "plugins: {member: ../author/jr.yaml}");
const suite = await put("suite/jr.yaml", "plugins: {left: ../left/jr.yaml, right: ../right/jr.yaml}");
const shared = await loadProject(suite);
const run = await put("suite/both.yaml", `tasks:
  - {id: l, run: {$left.member.mark: 1}}
  - {id: r, run: {$right.member.mark: 2}}`);
assert.deepEqual(await runComposition(run, null, shared.registry), [
  { id: "l", result: { v: 1, value: 1 } }, { id: "r", result: { v: 1, value: 2 } },
]);
await put("left/jr.yaml", "plugins: {back: ../suite/jr.yaml}");
await assert.rejects(loadProject(suite), /循环.*suite[/\\]jr\.yaml.*left[/\\]jr\.yaml.*suite[/\\]jr\.yaml/);
await put("app/jr.yaml", "plugins: {one: a, one: b}");
await assert.rejects(listProject(consumer), /jr\.yaml.*重复键/);
await put("app/jr.yaml", "plugins: {one: ../author/jr.yaml, one.mark: ../author/impl.mjs}");
await assert.rejects(loadProject(consumer), /jr\.yaml.*冲突.*one\.mark/);
console.log("跨套装共享、环路、重复键和同名冲突通过");
