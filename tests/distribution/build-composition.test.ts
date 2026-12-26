import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { buildBindings, writeComposition } from "../../plugins/build/composition.ts";
import { build } from "../../plugins/build/index.ts";
import { publicAction } from "../../plugins/declarations/artifact.ts";
import { readProjectDefinition } from "../../plugins/project/manifest.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function prepareRequest(manifest: string, file: (name: string) => string) {
  const project = await readProjectDefinition(manifest);
  return writeComposition({
    entry: { source: file("go.yaml"), composition: "cli", readOnly: false },
    project, selection: await buildBindings(project, {}), embedded: new Set(), providers: new Map(),
    main: file("go.js"), runtimeModule: join(import.meta.dirname, "../../plugins/build/standalone.ts"),
  });
}

test("私有动作和同名兄弟绑定都不能补齐依赖未导出的默认动作", async t => {
  const { put } = await projectWorkspace(t);
  const app = await put("app.yaml", "plugins: {lib.run: ./sibling.mjs, lib: ./empty.yaml}");
  const owner = await readProjectDefinition(app);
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
  const owner = await readProjectDefinition(app);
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
    const project = await readProjectDefinition(editor);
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
