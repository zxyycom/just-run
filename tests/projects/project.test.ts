import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { executeBatch } from "../../plugins/execution/index.ts";
import { listProject, loadProject, loadProjectRequest, runComposition } from "../../plugins/project/loader.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { invokeDependency } from "../../plugins/manager/dispatch.ts";
import { inspectProject, readProjectDefinition } from "../../plugins/project/manifest.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function cli(invoked: "jr" | "global-jr", dir: string, ...args: string[]): Promise<unknown> {
  const home = process.env.JR_HOME;
  assert(home);
  const { stdout } = await promisify(execFile)(process.execPath, [sourceLauncher, ...args], {
    cwd: dir, timeout: 15_000, windowsHide: true, env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: invoked, JR_HOME: home, HOME: home, USERPROFILE: home,
    },
  });
  return JSON.parse(stdout);
}

async function authorProject(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  const author = await put("author/jr.yaml", `name: stamp
version: 1.0.0
description: 标记输入
plugins:
  trace: {module: ./impl.mjs#trace, slots: [/before, /inside, /after]}
  buildOnly: {module: ./impl.mjs, dev: true}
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
  return { file, put, author, consumer };
}

test("从子目录选择最近项目；查看声明不导入模块，受信预览与运行使用同一动作", async (t) => {
  const { file, put } = await authorProject(t);
  const cwd = file("app/sub");
  await put("jr.yaml", "plugins: {wrong: ./missing.mjs}");
  await put("app/sub/request.yaml", "run: {$marker.mark: hello}");

  // 只读检查可以在安装依赖、编写模块之前使用；引用和动作即使同名也有不同含义。
  const pending = await put("source/jr.yaml", `name: inspect-me
plugins: {book: {project: notebook}, pack: {module: ./missing.mjs, dev: true}}
commands: {build: ./build.yaml}
defs:
  count: {commands: {"count <text>": $count}}
exports:
  cli: {notes: $/defs/count}
  actions: {count: ../author/impl.mjs}
`);
  assert.deepEqual(await cli("global-jr", cwd, "project", "inspect"), { plugins: { marker: "../author/jr.yaml" } });
  assert.deepEqual(await inspectProject(pending), {
    name: "inspect-me", plugins: { book: { project: "notebook" }, pack: { module: "./missing.mjs", dev: true } },
    commands: { build: "./build.yaml" },
    exports: { cli: { notes: { commands: { "count <text>": "$count" } } }, actions: { count: "../author/impl.mjs" } },
  });
  assert(!existsSync(file("author/loaded")), "检查声明不能导入目标模块");

  const mark = await cli("global-jr", cwd, "plugin", "info", "--project", "..", "--alias", "marker", "mark");
  assert.partialDeepStrictEqual(mark, {
    name: "marker.mark", project: "stamp", version: "1.0.0", description: "标记输入", example: "run: {$mark: hello}",
  });
  const loaded = file("author/loaded");
  assert(!existsSync(loaded), "发现不应加载模块");
  const preview = await cli("global-jr", cwd, "preview", "request.yaml");
  assert(Array.isArray(preview) && preview.length === 1);
  assert.partialDeepStrictEqual(preview[0], { action: "marker.mark", input: "hello" });
  assert(existsSync(loaded), "受信预览应加载模块");
  assert.deepEqual(await cli("global-jr", cwd, "run", "request.yaml"), [{ id: "default", result: { v: 1, value: "hello" } }]);
});

test("编辑器能直接使用笔记工具，书目项目只能经编辑器调用显式挂载的命令", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("notebook/jr.yaml", { exports: {
    actions: { count: "./text.mjs" }, cli: { notes: { commands: { "count <text>": "$count" } } },
  } });
  await put("notebook/text.mjs", "export default ({text}) => text.trim().length;");
  await put("wrong.mjs", "export default () => 99;");
  const plugins = { book: "../notebook/jr.yaml", count: "../wrong.mjs" };
  const catalog = await put("catalog/jr.yaml", { plugins: { editor: "../editor/jr.yaml", count: "../wrong.mjs" } });
  const caller = await readProjectDefinition(catalog);
  const text = "  Notes  ";
  const run = (dir: string, alias: string, name: string) =>
    invokeDependency(alias, name, ["count", text], { project: file(dir) });
  const counted = { exitCode: 0, stdout: "5\n", stderr: "" };
  const lookup = (name: string) => queryEntries("plugin", { alias: "editor", name, kind: "cli" }, catalog);
  for (const exports of [undefined, {}, { cli: { length: "book#cli/notes" } }]) {
    const editor = await put("editor/jr.yaml", { plugins, exports });
    const request = await loadProjectRequest(await readProjectDefinition(editor), { run: { "$book.count": { text } } });
    assert.deepEqual(await executeBatch(request), [{ id: "default", result: 5 }]);
    assert.deepEqual(await run("editor", "book", "notes"), counted);
    assert.partialDeepStrictEqual(await queryEntries("plugin", { alias: "book", name: "count" }, editor),
      { name: "book.count", kind: "action" });
    assert.partialDeepStrictEqual(await queryEntries("plugin", { alias: "book", name: "notes", launcher: "jr" }, editor),
      { name: "notes", invocation: "jr notes", directory: file("notebook") });

    const mounted = exports && "cli" in exports;
    const entries = mounted ? [{ name: "length", kind: "cli", project: "editor", version: "local", description: "" }] : [];
    assert.deepEqual(await queryEntries("plugin", {}, editor), entries);
    const provider = await queryEntries("project", { name: "editor" }, catalog);
    assert(provider && "entries" in provider);
    assert.deepEqual(provider.entries, entries);
    await assert.rejects(queryEntries("plugin", { name: "book.count" }, editor), /找不到公开入口.*book\.count/);
    await assert.rejects(queryEntries("plugin", { alias: "editor", name: "book.count", kind: "action" }, catalog),
      /未公开动作.*book\.count/);
    await assert.rejects(lookup("book.notes"), /找不到公开入口.*book\.notes/);
    await assert.rejects(run("catalog", "editor", "book.notes"), /找不到公开命令.*book\.notes/);
    await assert.rejects(loadProjectRequest(caller, { run: { "$editor.book.count": { text } } }),
      /editor\.book\.count.*未绑定实例/);
    if (mounted) {
      assert.partialDeepStrictEqual(await lookup("length"), { name: "length", declaration: { project: "notebook", name: "notes" } });
      assert.deepEqual(await run("catalog", "editor", "length"), counted);
    } else {
      await assert.rejects(lookup("length"), /找不到公开入口.*length/);
      await assert.rejects(run("catalog", "editor", "length"), /找不到公开命令.*length/);
    }
  }
});

test("开发标记不改变本项目的调用或跨项目的显式导出", async (t) => {
  const { file, author, consumer } = await authorProject(t);
  const { registry } = await loadProject(consumer);
  assert(!registry.has("marker.trace") && !registry.has("marker.buildOnly"));
  assert((await loadProject(author)).registry.has("buildOnly"));
  assert.deepEqual(await cli("global-jr", file("author"), "run", "buildOnly", "audit"),
    [{ id: "default", result: { v: 1, value: "audit" } }]);
  assert.deepEqual(await cli("jr", file("author"), "audit"), { v: 1, value: "audit" });
});

test("省略导出时开发绑定只在本地可用，旧分组和非布尔标记必须显式纠正", async t => {
  const { put } = await projectWorkspace(t);
  const owner = await put("owner/jr.yaml", { plugins: { review: { module: "./review.mjs", dev: true } } });
  const consumer = await put("app/jr.yaml", { plugins: { docs: "../owner/jr.yaml" } });
  await put("owner/review.mjs", "export default () => 'reviewed';");
  assert((await loadProject(owner)).registry.has("review"));
  assert.deepEqual(await listProject(owner), []);
  assert(!(await loadProject(consumer)).registry.has("docs.review"));
  await put("owner/jr.yaml", { plugins: { review: { module: "./review.mjs", dev: "false" } } });
  await assert.rejects(inspectProject(owner), /plugins\.review\.dev/);
  await put("owner/jr.yaml", { devPlugins: { review: "./review.mjs" } });
  await assert.rejects(inspectProject(owner), /devPlugins.*plugins.*dev: true.*exports/);
});

test("并发组合嵌套调用后仍取回各自的 $input，不向外泄露临时绑定", async (t) => {
  const { put, consumer } = await authorProject(t);
  const { registry } = await loadProject(consumer);
  const pair = await put("app/pair.yaml", `tasks:
  - {id: a, run: {$marker.outer: left}}
  - {id: b, run: {$marker.outer: right}}`);
  assert.deepEqual(await runComposition(pair, null, registry), [
    { id: "a", result: ["left", "middle", "left"] },
    { id: "b", result: ["right", "middle", "right"] },
  ]);
  assert(!registry.has("input"));
});

test("按别名查动作、逐层挂载命令时，结构化示例仍是业务输入", async (t) => {
  const { put } = await projectWorkspace(t);
  const command = { args: ["a.md", "--probe", "1"] };
  const action = { source: { file: "a.md", depth: 1 } };
  await put("reader/jr.yaml", { exports: {
    cli: { show: { call: "./show.mjs", argv: true, examples: [command] } },
    actions: { probe: { module: "./probe.mjs", examples: [action] } },
  } });
  const library = await put("library/jr.yaml", {
    plugins: { notes: "../reader/jr.yaml" }, exports: { cli: { read: "notes#cli/show" } },
  });
  const app = await put("app/jr.yaml", {
    plugins: { books: "../library/jr.yaml" }, exports: { cli: { browse: "books#cli/read" } },
  });
  assert.partialDeepStrictEqual(await queryEntries("plugin", { alias: "notes", name: "probe" }, library),
    { name: "notes.probe", example: action, examples: [action] });
  assert.partialDeepStrictEqual(await queryEntries("plugin", { name: "browse" }, app),
    { name: "browse", declaration: { name: "show" }, example: command, examples: [command] });
  await assert.rejects(queryEntries("plugin", { alias: "books", name: "notes.probe" }, app), /找不到公开入口.*notes\.probe/);
});

test("同一模块的具名导出分别执行，缺失成员定位到文件和函数", async (t) => {
  const { put } = await projectWorkspace(t);
  await put("math/math.mjs", "export const add = ({a,b}) => a+b, subtract = ({a,b}) => a-b;");
  await put("math/jr.yaml", "exports: {actions: {add: ./math.mjs#add, subtract: ./math.mjs#subtract}}");
  const consumer = await put("app/jr.yaml", "plugins: {calc: ../math/jr.yaml}");
  const math = await put("app/sub/math.yaml", `tasks:
  - {id: sum, run: {$calc.add: {a: 7, b: 2}}}
  - {id: diff, run: {$calc.subtract: {a: 7, b: 2}}}`);
  const { registry } = await loadProject(consumer);
  assert.deepEqual(await runComposition(math, null, registry), [
    { id: "sum", result: 9 }, { id: "diff", result: 5 },
  ]);
  await put("math/jr.yaml", "exports: {actions: {subtract: ./math.mjs#missing}}");
  await assert.rejects(loadProject(consumer), /math\.mjs.*missing/);
});

test("不同来路能共用同一依赖，真正成环、重复键和展开后同名都应拒绝", async (t) => {
  const { put, consumer } = await authorProject(t);
  for (const [side, value] of [["left", 1], ["right", 2]] as const) {
    await put(side + "/jr.yaml", {
      plugins: { member: "../author/jr.yaml" }, exports: { actions: { mark: "./mark.yaml" } },
    });
    await put(side + "/mark.yaml", { run: { "$member.mark": value } });
  }
  const suite = await put("suite/jr.yaml", "plugins: {left: ../left/jr.yaml, right: ../right/jr.yaml}");
  const shared = await loadProject(suite);
  const run = await put("suite/both.yaml", `tasks:
  - {id: l, run: {$left.mark: {}}}
  - {id: r, run: {$right.mark: {}}}`);
  assert.deepEqual(await runComposition(run, null, shared.registry), [
    { id: "l", result: { v: 1, value: 1 } }, { id: "r", result: { v: 1, value: 2 } },
  ]);
  await put("left/jr.yaml", "plugins: {back: ../suite/jr.yaml}");
  await assert.rejects(loadProject(suite), /循环.*suite[/\\]jr\.yaml.*left[/\\]jr\.yaml.*suite[/\\]jr\.yaml/);
  await put("app/jr.yaml", "plugins: {one: a, one: b}");
  await assert.rejects(listProject(consumer), /jr\.yaml.*重复键/);
  await put("app/jr.yaml", "plugins: {one: ../author/jr.yaml, one.mark: ../author/impl.mjs}");
  await assert.rejects(loadProject(consumer), /jr\.yaml.*冲突.*one\.mark/);
});
