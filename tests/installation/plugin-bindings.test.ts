import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { manifestState } from "../../plugins/install/state.ts";
import { use } from "../../plugins/manager/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("无锁首次 use 只改绑定的清单路径，重复启用沿用声明和锁", async t => {
  const { file, put } = await projectWorkspace(t);
  const code = "export default () => 6;";
  await put("app/studio/draw.mjs", code);
  const target = await put("app/studio/jr.yaml", {
    name: "studio", version: "1.0.0", exports: { actions: { draw: "draw.mjs" } },
    artifacts: { default: { "draw.mjs": { url: "./draw.mjs", sha256: hash("sha256", code) } } },
  });
  const app = await put("app/jr.yaml", `plugins:
  studio:
    module: './studio/jr.yaml' # 本地发行
    dev: true
    extra: {images: 6, commands: [draw, null]} # 使用方配置
  local: ./local.mjs
`);
  const input = { in: file("app"), target };
  await use(input);
  const read = () => Promise.all([readFile(app, "utf8"), readFile(file("app/jr.lock"), "utf8")]);
  const [manifest, lock] = await read();
  assert.deepEqual((await readAll(app)).plugins, {
    studio: { module: "studio/jr.yaml", dev: true, extra: { images: 6, commands: ["draw", null] } },
    local: "./local.mjs",
  });
  assert(manifest.includes("module: 'studio/jr.yaml' # 本地发行"));
  assert(manifest.includes("# 使用方配置"));
  assert.equal(JSON.parse(lock).plugins.studio.source, "studio/jr.yaml");
  await use(input);
  assert.deepEqual(await read(), [manifest, lock]);
});

test("路径与版本简写保留引号和注释，具名发行转快照时只留下适用的绑定数据", async t => {
  const { file } = await projectWorkspace(t);
  const original = `plugins:
  path: "./feed.yaml" # 路径
  stamp: '^1.0.0' # 版本
  old: {project: stamp, source: local, version: ^1.0.0, dev: false}
  lib: {package: lib, optional: true}`;
  const state = await manifestState(file("jr.yaml"), original);
  state.change("lib");
  state.change("lib", { package: "lib" });
  assert.equal((await state.render()).next, original);
  state.change("path", "feed.yaml");
  state.change("stamp", { release: "stamp", version: "^2.0.0" });
  state.change("old", { release: "stamp", source: "local", version: "^2.0.0" });
  assert.deepEqual((await state.render()).definition.plugins.old,
    { project: "stamp", source: "local", version: "^2.0.0", dev: false });
  state.change("old", "./snapshot/jr.yaml");
  const { next, definition } = await state.render();
  assert(next?.includes('path: "feed.yaml" # 路径'));
  assert(next?.includes("stamp: '^2.0.0' # 版本"));
  assert.deepEqual(definition.plugins.old, { module: "./snapshot/jr.yaml", dev: false });
  assert.deepEqual(definition.plugins.lib, { package: "lib", optional: true });
});

test("改动波及其他绑定的配置或换源会丢字段时，指出需要手改的声明", async t => {
  const { file } = await projectWorkspace(t);
  const state = await manifestState(file("jr.yaml"), `plugins:
  studio: {module: ./feed.yaml, dev: true, extra: 6}
  local: {module: ./local.mjs, schema: $/plugins/studio/module}
`);
  state.change("studio", "feed.yaml");
  await assert.rejects(state.render(), /plugins\.local.*直接编辑/);
  state.change("studio", { release: "studio" });
  await assert.rejects(state.render(), /plugins\.studio.*无法保留.*直接编辑/);
  state.change("studio");
  await assert.rejects(state.render(), /plugins\.studio.*直接编辑.*plugins\/local\/schema/);
});
