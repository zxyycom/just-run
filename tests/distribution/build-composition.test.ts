import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { compositionBindings, writeComposition } from "../../plugins/build/composition.ts";
import { readProjectDefinition } from "../../plugins/project/manifest.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("同名兄弟绑定不能补齐依赖项目缺失的默认动作", async t => {
  const { put } = await projectWorkspace(t);
  const app = await put("app.yaml", "plugins: {lib.run: ./sibling.mjs, lib: ./empty.yaml}");
  await put("empty.yaml", "defaultAction: run\nplugins: {}");
  await assert.rejects(compositionBindings(await readProjectDefinition(app)), /缺少默认动作 run/);
});

test("第二个别名读取同一路径的新声明，不能复用旧的空绑定或跳过判环", async t => {
  const { file, put } = await projectWorkspace(t);
  const app = await put("aliases.yaml", "plugins: {left: ./lib.yaml, right: ./lib.yaml}");
  const lib = file("lib.yaml");
  const owner = await readProjectDefinition(app);
  // 在选取第二个别名时切换同一路径的声明，不依赖文件时间戳或并发时序。
  function revised(next: string) {
    writeFileSync(lib, "exports: {cli: {go: ./go.mjs}}");
    return compositionBindings({ ...owner, refs: {
      left: owner.refs.left,
      get right() { writeFileSync(lib, next); return owner.refs.right; },
    } });
  }
  assert.deepEqual([...(await revised("plugins: {go: ./go.mjs}")).keys()], ["right.go"]);
  await assert.rejects(revised("plugins: {back: ./aliases.yaml}"), /项目循环依赖/);
  await assert.rejects(revised("defaultAction: missing"), /缺少默认动作 missing/);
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
  async function prepare() {
    const project = await readProjectDefinition(manifest);
    return writeComposition({
      entry: { source: file("go.yaml"), composition: "cli", readOnly: false },
      project, locals: await compositionBindings(project), embedded: new Set(), providers: new Map(),
      main: file("go.js"), runtimeModule: join(import.meta.dirname, "../../plugins/build/standalone.ts"),
    });
  }
  return { prepare, put };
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
