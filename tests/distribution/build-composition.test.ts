import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { buildBindings, writeComposition } from "../../plugins/build/composition.ts";
import { descriptionBlock } from "../../plugins/build/descriptions.ts";
import { build } from "../../plugins/build/index.ts";
import { object } from "../../plugins/contracts/model.ts";
import { publicAction } from "../../plugins/declarations/artifact.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function prepareRequest(manifest: string, file: (name: string) => string) {
  const definition = await readAll(manifest);
  return writeComposition({
    entry: { source: file("go.yaml"), composition: "cli", readOnly: false },
    definition, selection: await buildBindings(definition, {}), embedded: new Set(), providers: new Map(),
    main: file("go.js"), runtimeModule: join(import.meta.dirname, "../../plugins/build/standalone.ts"),
  });
}

test("新尾标分别写入转导方、命令声明方和动作提供方，不依赖旧拼写读回", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", {
    name: "editor", version: "1.0.0", plugins: { lib: "./book.yaml" }, exports: { cli: { peek: "lib#cli/read" } },
  });
  await put("book.yaml", {
    name: "book", version: "2.0.0", plugins: { impl: "./text.yaml" }, exports: { cli: { read: { call: "$impl.count" } } },
  });
  await put("text.yaml", { name: "text", version: "3.0.0", exports: { actions: { count: "./count.mjs" } } });
  await put("count.mjs", "export default () => 1;");
  const definition = await readAll(manifest);
  const { name, tree, targets } = await commandTree(definition, "peek");
  const command = { name, tree, targets };
  const { bindings } = await writeComposition({
    entry: { source: manifest, tree: command, readOnly: false },
    definition, selection: await buildBindings(definition, {}), embedded: new Set(), providers: new Map(),
    main: file("peek.js"), runtimeModule: join(import.meta.dirname, "../../plugins/build/standalone.ts"),
  });
  const block = descriptionBlock(definition, command, new Map([[name, command]]), [], bindings);
  const [line] = block.toString().trim().split("\n");
  const header: unknown = JSON.parse(line.slice(2));
  assert(object(header) && object(header.entries));
  assert.partialDeepStrictEqual(header, { provider: "editor", version: "1.0.0" });
  assert(!Object.hasOwn(header, "project"));
  assert.deepEqual(header.entries.peek, { provider: "book", version: "2.0.0", alias: "lib", name: "read" });
  assert.deepEqual(header.binding, { kind: "action", provider: "text", version: "3.0.0", action: "count" });
});

test("交付根命令逐项取组和默认签名的声明，不补入子命令或插件说明", async t => {
  const { put } = await projectWorkspace(t);
  const paint = { call: "./paint.mjs", description: "默认画笔", capabilities: { color: true } };
  const commands = { save: { ...paint, description: "保存", capabilities: { color: false } }, "[file]": paint };
  const file = await put("jr.yaml", {
    description: "画室", exports: { cli: {
      brush: { commands }, fixed: { commands, capabilities: {} }, menu: { save: paint },
    } },
  });
  await put("paint.mjs", "export default () => 1;");
  const { directory } = await build({ file, args: [] });
  const report = await readDocument(join(directory, "build.json"));
  assert(object(report) && object(report.exports));
  assert.deepEqual(report.exports.cli, {
    brush: { module: "brush.mjs", description: paint.description, capabilities: paint.capabilities },
    fixed: { module: "fixed.mjs", description: paint.description, capabilities: {} },
    menu: { module: "menu.mjs" },
  });
});

test("私有动作和同名兄弟绑定都不能补齐依赖未导出的默认动作", async t => {
  const { put } = await projectWorkspace(t);
  const app = await put("app.yaml", "plugins: {lib.run: ./sibling.mjs, lib: ./empty.yaml}");
  const owner = await readAll(app);
  for (const exports of [undefined, {}]) {
    await put("empty.yaml", { defaultAction: "run", plugins: { run: "./private.mjs" }, exports });
    const bindings = await buildBindings(owner, {});
    await assert.rejects(bindings.resolve(owner, "lib", app), /defaultAction.*run.*公开动作/);
  }
});

test("不同别名各自选取声明，点名不穿透空项目也不跳过直接循环或重名", async t => {
  const { put } = await projectWorkspace(t);
  const app = await put("aliases.yaml", `plugins: {left: ./lib.yaml, right: ./lib.yaml, right.go: ./local.mjs, self: ./aliases.yaml}
exports: {actions: {go: ./go.mjs}}`);
  const owner = await readAll(app);
  const bindings = await buildBindings(owner, {});
  const lookup = (name: string) => bindings.resolve(owner, name, app);
  await put("lib.yaml", "plugins: {go: ./go.mjs, back: ./aliases.yaml}");
  assert.equal(await lookup("left.go"), undefined);
  await put("lib.yaml", "defaultAction: go\nexports: {actions: {go: ./go.mjs}}");
  assert.equal((await lookup("right"))?.name, "go");
  await assert.rejects(lookup("right.go"), /最终名称冲突.*right\.go/);
  await assert.rejects(lookup("self.go"), /项目循环依赖/);
});

test("省略与空导出都保留本地绑定，但不提供构建入口、制品动作名或跨层调用", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("count.mjs", "export default () => 5;");
  await put("book.yaml", "exports: {actions: {count: ./count.mjs}}");
  const app = await put("app.yaml", "plugins: {editor: ./editor.yaml}\nexports: {cli: {go: ./go.yaml}}");
  for (const exports of [undefined, {}]) {
    const editor = await put("editor.yaml", { plugins: { book: "./book.yaml", local: "./work.mjs" }, exports });
    const project = await readAll(editor);
    const bindings = await buildBindings(project, {});
    assert.equal((await bindings.resolve(project, "local", editor))?.name, "local");
    assert.equal(publicAction(project, "local").action, undefined);
    await assert.rejects(build({ definition: project, args: [] }), /无可构建的入口/);
    await assert.rejects(build({ definition: project, args: [] }, { entries: { actions: ["local"] } }), /local.*入口不存在/);
    await put("go.yaml", "run: {$book.count: {}}");
    await prepareRequest(editor, file);
    await put("go.yaml", "run: {$editor.book.count: {}}");
    await assert.rejects(prepareRequest(app, file), /固定组合需要本地绑定 \$editor\.book\.count/);
  }
});

// 两个分支会复用同一个请求文件：构造生成阶段的输入，无需编译或运行制品。
async function branches(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", `plugins:
  collect: {module: ./collect.mjs, slots: ["/*"]}
  left: ./lib.yaml
  other: ./other.yaml
`);
  await put("via.yaml", "run: {$inner: {}}");
  await put("inner.yaml", "run: {$count: marker}");
  return { prepare: () => prepareRequest(manifest, file), put };
}

test("同一文件先按可写组合展开，后续只读入口仍须拒绝写动作", async t => {
  const { put, prepare } = await branches(t);
  await put("go.yaml", "run: {$collect: [{$left.first: {}}, {$left.second: {}}]}");
  const library = (readOnly: boolean) => put("lib.yaml", `plugins: {count: ./count.mjs}
exports:
  actions:
    first: ./via.yaml
    second: {module: ./via.yaml, readOnly: ${readOnly}}
    inner: ./inner.yaml
`);
  await put("other.yaml", "plugins: {}");
  await library(false);
  await prepare();
  await library(true);
  await assert.rejects(prepare(), /只读组合.*\$inner/);
});

test("跨作用域复用已展开的组合时，它的子请求不能是当前路径的祖先", async t => {
  const { put, prepare } = await branches(t);
  await put("go.yaml", "run: {$collect: [{$left.first: {}}, {$other.first: {}}]}");
  await put("lib.yaml", "plugins: {count: ./count.mjs}\nexports: {actions: {first: ./via.yaml, inner: ./inner.yaml}}");
  await put("other.yaml", "plugins: {left: ./lib.yaml}\nexports: {actions: {first: ./inner.yaml, count: ./back.yaml}}");
  await put("back.yaml", "run: {$input: {}}");
  await prepare();
  await put("back.yaml", "run: {$left.first: {}}");
  await assert.rejects(prepare(), /inner\.yaml.*固定组合循环引用/);
});
