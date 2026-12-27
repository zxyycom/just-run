import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { checkArtifactPaths, locked, releaseMetadata, resolveRelease, splitDocs } from "../../plugins/sources/release.ts";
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

test("文档路径与章节分开检查，不把章节当文件路径或解码", () => {
  assert.deepEqual(splitDocs("./文档/使用 方式.md#短序列%20绘图#一", "docs"),
    { path: "文档/使用 方式.md", fragment: "短序列%20绘图#一" });
  for (const value of [null, {}, "", "#标题", "/a", "./../a", "a\\b", "C:/a", "https://a", "a/%2e%2e/b", "nul.txt"]) {
    assert.throws(() => splitDocs(value, "exports.cli.read.docs"), /exports\.cli\.read\.docs/);
  }
});

test("旧锁仅保留 docs 中的章节，读取不补字段，新映射不能改写章节", () => {
  const documentation = { status: "mapped", entry: "README.md" };
  const old = {
    source: "./feed.yaml", name: inner.name, version: inner.version, exports: { ...inner.exports, cli: {} },
    platform: "default", artifacts: { ...inner.artifacts.default, "README.md": { url: "./README.md", sha256: "b".repeat(64) } },
    plugins: {}, documentation, manifestFields: { docs: "./README.md#入门" },
  };
  const saved = JSON.stringify(old);
  assert.equal(JSON.stringify(locked(saved, "jr.lock", "browse")), saved);
  assert.equal(JSON.stringify(locked(saved, "jr.lock")), saved);
  const changed = { ...old, documentation: { ...documentation, fragment: "别处" } };
  assert.throws(() => locked(JSON.stringify(changed), "jr.lock", "browse"), /章节与 docs 不符/);
});

test("发行入口只能映射到资源，不能指向同批入口制品或覆盖原章节", () => {
  const guide = { status: "mapped", entry: "guide.md" };
  const release = (action = guide, cli = guide) => releaseMetadata({
    ...inner, artifacts: { default: {
      ...inner.artifacts.default,
      "print.mjs": { url: "./print.mjs", sha256: "b".repeat(64) },
      "guide.md": { url: "./guide.md", sha256: "c".repeat(64) },
    } },
    exports: {
      actions: { mark: { module: "mark.mjs", docs: "./read.md#标记", documentation: action } },
      cli: { print: { module: "print.mjs", docs: "./read.md#打印", documentation: cli } },
    },
  }, "release.yaml").pin;
  assert.partialDeepStrictEqual(release().exports, {
    actions: { mark: { documentation: guide } }, cli: { print: { documentation: guide } },
  });
  assert.throws(() => release({ ...guide, entry: "missing.md" }), /文档入口不在资源清单/);
  assert.throws(() => release({ ...guide, entry: "print.mjs" }), /文档入口不在资源清单/);
  assert.throws(() => release(guide, { ...guide, entry: "mark.mjs" }), /文档入口不在资源清单/);
  const redirected = { ...guide, fragment: "别处" };
  assert.throws(() => release(redirected), /入口章节/);
});
