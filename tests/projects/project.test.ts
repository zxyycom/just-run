import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { promisify } from "node:util";
import { inspectManifest, readActions, readAll } from "../../plugins/declarations/manifest.ts";
import { executeBatch } from "../../plugins/execution/index.ts";
import { run } from "../../plugins/local/index.ts";
import { loadActions, prepareLocalRequest, runComposition } from "../../plugins/local/requests.ts";
import { queryDependencies, queryEntries } from "../../plugins/manager/discovery.ts";
import { invokeDependency } from "../../plugins/manager/dispatch.ts";
import { openActions } from "../../plugins/runtime/actions.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function cli(invoked: "jr" | "global-jr", cwd: string, ...args: string[]): Promise<unknown> {
  const home = process.env.JR_HOME;
  assert(home);
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [sourceLauncher, ...args], {
    cwd, timeout: 15_000, windowsHide: true, env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: invoked, JR_HOME: home, HOME: home, USERPROFILE: home,
    },
  });
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

test("从子目录选择最近项目；检查声明不导入模块，受信预览与运行使用同一动作", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("jr.yaml", "plugins: {wrong: ./missing.mjs}");
  const app = await put("app/jr.yaml", "plugins: {marker: ../author/jr.yaml, pending: {release: book}}");
  const target = await put("app/sub/request.yaml", "run: {$marker.mark: hello}");
  await put("author/jr.yaml", {
    name: "stamp", description: "标记输入", exports: { actions: { mark: "./impl.mjs" } },
  });
  await put("author/impl.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default value => ({value});`);
  const cwd = file("app/sub");
  assert.deepEqual(await cli("global-jr", cwd, "inspect"), {
    plugins: { marker: "../author/jr.yaml", pending: { release: "book" } },
  });
  assert.partialDeepStrictEqual(await queryEntries({ from: "marker", name: "mark" }, app),
    { name: "marker.mark", provider: "stamp", description: "" });
  assert(!existsSync(file("author/loaded")));
  const preview = await cli("global-jr", cwd, "preview", "request.yaml");
  assert(Array.isArray(preview) && preview.length === 1);
  assert.partialDeepStrictEqual(preview[0], { action: "marker.mark", input: "hello" });
  assert(existsSync(file("author/loaded")));
  const result = await run({ in: file("app"), target });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ id: "default", result: { value: "hello" } }]);
});

test("省略或清空导出不转导依赖；显式挂载只公开新名字，仍在原声明处执行", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("notebook/jr.yaml", { exports: {
    actions: { count: { module: "./text.mjs", examples: [{ text: "abc" }] } },
    cli: { "notes <text>": { call: "$count", examples: [{ text: "hello" }] } },
  } });
  await put("notebook/text.mjs", "export default ({text}) => text.trim().length;");
  await put("wrong.mjs", "export default () => 99;");
  const plugins = { book: "../notebook/jr.yaml", count: "../wrong.mjs" };
  const consumer = { editor: "../editor/jr.yaml", count: "../wrong.mjs" };
  const catalog = await put("catalog/jr.yaml", { plugins: consumer });
  const caller = await readAll(catalog);
  const text = "  Notes  ";
  const invoke = (name: string) => invokeDependency("editor", name, [text], { in: file("catalog") });
  const counted = { exitCode: 0, stdout: "5\n", stderr: "" };
  const editor = await put("editor/jr.yaml", { plugins });
  assert.deepEqual(await invokeDependency("book", "notes", [text], { in: file("editor") }), counted);
  assert.partialDeepStrictEqual(await queryEntries({ from: "book", name: "count" }, editor),
    { name: "book.count", example: { text: "abc" }, examples: [{ text: "abc" }] });
  const provider = await queryDependencies({ alias: "editor" }, catalog);
  assert(provider && "entries" in provider);
  assert.deepEqual(provider.entries, []);
  await assert.rejects(queryEntries({ from: "editor", name: "book.count", kind: "action" }, catalog),
    /未公开动作.*book\.count/);
  await assert.rejects(queryEntries({ from: "editor", name: "book.notes", kind: "cli" }, catalog),
    /找不到公开入口.*book\.notes/);
  await assert.rejects(prepareLocalRequest(caller, { run: { "$editor.book.count": { text } } }),
    /editor\.book\.count.*未绑定实例/);

  for (const empty of [false, true]) {
    if (empty) await put("editor/jr.yaml", { plugins, exports: {} });
    const state = empty ? "空导出" : "省略导出";
    const request = await prepareLocalRequest(await readActions(editor), { run: { "$book.count": { text } } });
    assert.deepEqual(await executeBatch(request), [{ id: "default", result: 5 }], state);
    assert.deepEqual(await queryEntries({}, editor), [], state);
    await assert.rejects(prepareLocalRequest(caller, { run: { "$editor.count": { text } } }),
      /editor\.count.*未绑定实例/, state);
    await assert.rejects(invoke("book.notes"), /找不到公开命令.*book\.notes/, state);
  }

  await put("editor/jr.yaml", { plugins, exports: { cli: { length: "book#cli/notes" } } });
  const entries = await queryEntries({}, editor);
  assert(Array.isArray(entries) && entries.length === 1);
  assert.partialDeepStrictEqual(entries[0], { name: "length", kind: "cli", provider: "editor" });
  assert.deepEqual(await invoke("length"), counted);
  await assert.rejects(invoke("book.notes"), /找不到公开命令.*book\.notes/);
  await put("catalog/jr.yaml", { plugins: consumer, exports: { cli: { browse: "editor#cli/length" } } });
  assert.partialDeepStrictEqual(await queryEntries({ name: "browse" }, catalog), {
    name: "browse", declaration: { provider: "notebook", name: "notes" },
    example: { text: "hello" }, examples: [{ text: "hello" }],
  });
});

test("开发绑定可供作者命令和公开组合使用，不直接公开；旧分组与非布尔标记拒绝", async t => {
  const { put, file } = await projectWorkspace(t);
  const owner = await put("owner/jr.yaml", {
    plugins: { review: { module: "./review.mjs", dev: true } },
    commands: { audit: "./check.yaml" }, exports: { actions: { check: "./check.yaml" } },
  });
  await put("owner/check.yaml", "run: {$review: audit}");
  await put("owner/review.mjs", "export default value => 'reviewed:' + value;");
  const app = await put("app/jr.yaml", { plugins: { docs: "../owner/jr.yaml" } });
  assert.equal(await cli("jr", file("owner"), "audit"), "reviewed:audit");
  const caller = await readAll(app);
  assert.deepEqual(await executeBatch(await prepareLocalRequest(caller, { run: { "$docs.check": null } })),
    [{ id: "default", result: "reviewed:audit" }]);
  await assert.rejects(prepareLocalRequest(caller, { run: { "$docs.review": null } }), /docs\.review.*未绑定实例/);
  await put("owner/jr.yaml", { plugins: { review: { module: "./review.mjs", dev: "false" } } });
  await assert.rejects(inspectManifest(owner), /plugins\.review\.dev/);
  await put("owner/jr.yaml", { devPlugins: { review: "./review.mjs" } });
  await assert.rejects(inspectManifest(owner), /devPlugins.*plugins.*dev: true.*exports/);
});

test("并发组合嵌套调用后仍取回各自的 $input，不向外泄露临时绑定", async t => {
  const { put } = await projectWorkspace(t);
  const owner = await put("jr.yaml", {
    plugins: { trace: { module: "./trace.mjs", slots: ["/before", "/inside", "/after"] } },
    exports: { actions: { outer: "./outer.yaml", inner: "./inner.yaml" } },
  });
  await put("trace.mjs", `const ready = Promise.withResolvers();
    let count = 0;
    export default async function trace({before, inside, after}, ctx) {
      const first = await ctx.get(before);
      if (++count === 2) ready.resolve();
      await ready.promise;
      return [first, await ctx.call(inside), await ctx.get(after)];
    }`);
  await put("inner.yaml", "run: {$input: {}}");
  await put("outer.yaml", "run: {$trace: {before: {$input: {}}, inside: {$inner: middle}, after: {$input: {}}}}");
  const { registry } = await loadActions(owner);
  const pair = await put("pair.yaml", { tasks: [
    { id: "a", run: { $outer: "left" } }, { id: "b", run: { $outer: "right" } },
  ] });
  assert.deepEqual(await runComposition(pair, null, registry), [
    { id: "a", result: ["left", "middle", "left"] },
    { id: "b", result: ["right", "middle", "right"] },
  ]);
  assert(!registry.has("input"));
});

test("同一模块的具名导出分别执行，缺失成员定位到文件和函数", async t => {
  const { put, cleanup } = await projectWorkspace(t);
  await put("math.mjs", "export const add = ({a,b}) => a+b, subtract = ({a,b}) => a-b;");
  const file = await put("jr.yaml", { exports: { actions: {
    add: "./math.mjs#add", subtract: "./math.mjs#subtract", bad: "./math.mjs#missing",
  } } });
  const math = await openActions(file);
  cleanup.defer(() => math.close());
  const input = { a: 7, b: 2 };
  assert.equal(await math.call("add", input), 9);
  assert.equal(await math.call("subtract", input), 5);
  await assert.rejects(math.call("bad", input), /math\.mjs.*missing/);
});
