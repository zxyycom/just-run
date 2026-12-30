import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { checkArtifactPaths, locked, resolveRelease } from "../../plugins/sources/release.ts";
import { projectWorkspace } from "../support/workspace.ts";

const inner = {
  name: "inner", version: "1.0.0", exports: { actions: { mark: "mark.mjs" } },
  artifacts: { default: { "mark.mjs": { url: "./mark.mjs", sha256: "a".repeat(64) } } },
};

async function index(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  await put("inner/jr.yaml", inner);
  await put("index.yaml", { ...inner, versions: { "1.0.0": "./inner/jr.yaml" }, plugins: { back: "./branch.yaml" } });
  return { root: file("root.yaml"), put };
}

test("两个别名命中同一发行索引，锁分别保留原相对地址与选中的清单", async t => {
  const { root } = await index(t);
  const pair = await resolveRelease({ ...inner, plugins: { a: "./index.yaml", b: "index.yaml" } }, root);
  assert.partialDeepStrictEqual(pair.plugins, {
    a: { source: "./index.yaml", manifest: "./inner/jr.yaml" },
    b: { source: "index.yaml", manifest: "./inner/jr.yaml" },
  });
});

test("同一文件先作索引再作版本清单，仍能检测第二条路径的回边", async t => {
  const { root, put } = await index(t);
  await put("branch.yaml", { ...inner, plugins: { item: "./index.yaml" } });
  await put("select.yaml", { versions: { "1.0.0": "./index.yaml" } });
  await assert.rejects(resolveRelease({ ...inner, plugins: { first: "./branch.yaml", second: "./select.yaml" } }, root),
    /发行依赖循环：.*select\.yaml.*index\.yaml.*branch\.yaml.*index\.yaml/);
});

test("制品路径拒绝越界、保留名、不区分大小写的重复和文件目录冲突", () => {
  checkArtifactPaths(["README.md", "docs/sample files/用法.md"]);
  for (const path of ["../escape", "C:/escape", "a\\b", "jr.lock/x", "JR.yaml", "docs/CON.txt"]) {
    assert.throws(() => checkArtifactPaths([path]), /制品路径无效/, path);
  }
  assert.throws(() => checkArtifactPaths(["ReadMe.md", "README.md"]), /制品路径重复/);
  assert.throws(() => checkArtifactPaths(["docs/x", "Docs"]), /制品路径冲突/);
});

test("读取旧锁不补文档章节或改变缓存身份", () => {
  const documentation = { status: "mapped", entry: "README.md" };
  const old = {
    source: "./feed.yaml", name: inner.name, version: inner.version, exports: { ...inner.exports, cli: {} },
    platform: "default", artifacts: { ...inner.artifacts.default, "README.md": { url: "./README.md", sha256: "b".repeat(64) } },
    plugins: {}, documentation, manifestFields: { docs: "./README.md#入门" },
  };
  const saved = JSON.stringify(old);
  assert.equal(JSON.stringify(locked(saved, "jr.lock", "browse")), saved);
  assert.equal(JSON.stringify(locked(saved, "jr.lock")), saved);
});
