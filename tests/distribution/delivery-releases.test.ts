import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { expandManifest } from "@just-run/dsl";
import { main } from "../../plugins/delivery/install.ts";
import { bundle, collectBundle } from "../../plugins/delivery/bundle.ts";
import { stageReleases } from "../../plugins/delivery/releases.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { isStringArray, object, type Json } from "../../plugins/contracts/model.ts";
import { writeJRBuild } from "../support/delivery.ts";
import { projectWorkspace } from "../support/workspace.ts";

const sql = "SELECT 1;";
const query = 'import {readFileSync} from "node:fs"; export const lookup = () => readFileSync(new URL("schema.sql", import.meta.url), "utf8");';
const settings = { id: "dictionary", fields: { language: { schema: { type: "string" }, default: "zh" } } };
const service = { actions: ["query"] };
const schema = { type: "string" };
const extension = { commands: ["keep", null, false], file: "./not-an-artifact" };

async function fixture(t: TestContext, extra: Record<string, string> = {}) {
  const { put, file, home } = await projectWorkspace(t);
  async function release(path: string, metadata: object, files: Record<string, string>) {
    const artifacts = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([target, bytes]) => {
      const url = "origin/" + target;
      await put("feed/" + path + "/" + url, bytes);
      return [target, { url, sha256: hash("sha256", bytes) }];
    })));
    return put("feed/" + path + "/jr.yaml", { ...metadata, artifacts: { default: artifacts } });
  }
  await release("child", {
    name: "engine", version: "2.0.0", source: "author", platform: null, manifestFields: extension,
    exports: { actions: { token: "./engine.mjs" }, custom: extension },
  }, { "engine.mjs": "export default () => 'engine';\n" });
  const origin = await release("parent", {
    name: "dictionary", version: "1.2.3", description: "查词", defaultAction: "query", defaultService: "reading",
    settings, plugins: { engine: { module: "../child/jr.yaml", config: extension } },
    exports: { actions: { query: { module: "./lookup.mjs#lookup", schema: "./query.json" } }, services: { reading: service } },
  }, { "lookup.mjs": query, "schema.sql": sql, "query.json": JSON.stringify(schema), ...extra });
  const app = await put("app/jr.yaml", {
    name: "reader", version: "1.0.0", description: "读者", deliveryPortable: true, plugins: { dict: origin, local: "./local/jr.yaml" },
  });
  await put("app/local/jr.yaml", { name: "local", exports: { actions: { noop: "./noop.mjs" } } });
  await put("app/local/noop.mjs", "export default () => 0;\n");
  await manageDependencies("install", {}, app);
  return { app, origin, file, put, home };
}

async function bundleFixture(t: TestContext) {
  const project = await fixture(t);
  await writeJRBuild(project.file("jr"), { portable: true });
  return project;
}

test("通用应用包安装后从发行快照读取 SQL，无需源项目、发行源或作者缓存", async t => {
  const { app, file, put, home } = await bundleFixture(t);
  const lock = await readFile(file("app/jr.lock"));
  const author = await readFile(app);
  await rename(file("feed"), file("hidden"));
  const archive = file("app.install.mjs");
  await bundle(archive, { directory: file("app"), jr: file("jr") });
  assert.deepEqual(await readFile(file("app/jr.lock")), lock);
  assert.deepEqual(await readFile(app), author);
  await rename(file("app"), file("old-author"));
  await rename(home, file("old-cache"));
  await main(["--from", archive, "--dir", file("installed")]);
  const installed = JSON.parse(await readFile(file("installed/manifest.json"), "utf8"));
  assert.partialDeepStrictEqual(installed, { format: 2, platform: "any" });

  const project = await readAll(file("installed/project/jr.yaml"));
  assert.equal(project.description, "读者");
  assert.equal(project.refs.local, "./local/jr.yaml");
  assert.match(String(project.refs.dict), /^\.\/\.jr-releases\/.+\/jr\.yaml$/);
  const selected = await selectDependency(project.file, "dict", project.refs.dict);
  const provider = await readAll(selected.file);
  assert.equal(provider.version, "1.2.3");
  assert.equal(provider.defaultAction, "query");
  assert.equal(provider.doc.defaultService, "reading");
  assert.deepEqual(provider.actions.query, { module: "./lookup.mjs#lookup", schema: "./query.json" });
  assert(object(provider.doc.exports));
  assert.deepEqual(provider.doc.exports.services, { reading: service });
  assert.deepEqual(provider.doc.settings, settings);
  assert(isStringArray(provider.doc.resources));
  assert.deepEqual(provider.doc.resources.toSorted(), ["query.json", "schema.sql"]);
  assert.deepEqual(await readFile(join(dirname(provider.file), "lookup.mjs")), Buffer.from(query));
  assert.deepEqual(await readFile(join(dirname(provider.file), "schema.sql")), Buffer.from(sql));
  const metadata: unknown = JSON.parse(await readFile(join(dirname(provider.file), "release.json"), "utf8"));
  assert.deepEqual(metadata, {
    name: "dictionary", version: "1.2.3", platform: "default",
    files: { "lookup.mjs": hash("sha256", query), "query.json": hash("sha256", JSON.stringify(schema)), "schema.sql": hash("sha256", sql) },
  });
  assert.match(String(provider.refs.engine), /^\.\/\.dependencies\/.+\/jr\.yaml$/);
  assert.deepEqual(provider.plugins.engine, { module: provider.refs.engine, config: extension });
  for (const key of ["source", "sourceName", "platform", "manifest", "manifestFields", "artifacts"]) {
    assert(!Object.hasOwn(provider.doc, key), key);
  }
  const engine = await selectDependency(provider.file, "engine", provider.refs.engine);
  const { doc } = await readAll(engine.file);
  assert.partialDeepStrictEqual(doc, { version: "2.0.0", source: "author", platform: null });
  assert.deepEqual(doc.manifestFields, extension);
  assert(object(doc.exports));
  assert.deepEqual(doc.exports.custom, extension);
  for (const manifest of [project, provider, { file: engine.file }]) {
    const bytes = await readFile(manifest.file, "utf8");
    for (const origin of [file("feed"), "origin/", "../child/jr.yaml", home]) assert.ok(!bytes.includes(origin), origin);
    await assert.rejects(readFile(join(dirname(manifest.file), "jr.lock")), { code: "ENOENT" });
  }

  const request = await put("outside/lookup.yaml", "run: {$dict.query: apple}\n");
  const result = execFileSync(process.execPath, [
    sourceLauncher, "run", "--in", file("installed/project"), request,
  ], {
    cwd: file("outside"), env: { ...process.env, JR_INVOKED_AS: "global-jr", PATH: "" }, encoding: "utf8", stdio: "pipe",
  });
  assert.deepEqual(JSON.parse(result), [{ id: "default", result: sql }]);
});

test("开发发行绑定按选择快照，不改写源锁", async t => {
  const { app, file } = await bundleFixture(t);
  const root = JSON.parse(await readFile(app, "utf8"));
  root.plugins.dict = { module: root.plugins.dict, dev: true };
  await writeFile(app, JSON.stringify(root));
  const lock = await readFile(file("app/jr.lock"), "utf8");
  await mkdir(file("excluded"));
  await collectBundle(file("excluded"), { directory: file("app"), jr: file("jr") });
  assert.equal((await readAll(file("excluded/project/jr.yaml"))).plugins.dict, undefined);
  await assert.rejects(readFile(file("excluded/project/.jr-releases/" + hash("sha256", "dict") + "/jr.yaml")), { code: "ENOENT" });
  await mkdir(file("included"));
  await collectBundle(file("included"), { directory: file("app"), jr: file("jr"), bindings: { dict: "include" } });
  const included = await readAll(file("included/project/jr.yaml"));
  assert.match(String(included.refs.dict), /^\.\/\.jr-releases\//);
  root.exports = { cli: { lookup: "dict#cli/lookup" } };
  await writeFile(app, JSON.stringify(root));
  await mkdir(file("required"));
  await assert.rejects(collectBundle(file("required"), { directory: file("app"), jr: file("jr") }), /exports\.cli.*bindings\.dict.*include/);
  assert.equal(await readFile(file("app/jr.lock"), "utf8"), lock);
});

const dictionary = {
  name: "dictionary", version: "1.0.0", plugins: {}, exports: { actions: { query: "./lookup.mjs#lookup" }, cli: {} },
};

async function snapshotFixture(t: TestContext, manifestFields: Record<string, Json>) {
  const { put, file } = await projectWorkspace(t);
  const source = "../feed/jr.yaml";
  const app = await put("app/jr.yaml", { name: "reader", version: "1.0.0", plugins: { dict: source } });
  await put("feed/lookup.mjs", query);
  await put("feed/schema.sql", sql);
  const artifacts = {
    "lookup.mjs": { url: "lookup.mjs", sha256: hash("sha256", query) },
    "schema.sql": { url: "schema.sql", sha256: hash("sha256", sql) },
  };
  const dict = { ...dictionary, source, platform: "default", artifacts, manifestFields };
  const saved = JSON.stringify({ plugins: { dict } });
  const lock = await put("app/jr.lock", saved);
  await manageDependencies("install", { frozenLockfile: true }, app);
  const cached = await selectDependency(app, "dict", source);
  const { doc } = await readAll(cached.file);
  assert.partialDeepStrictEqual(doc, manifestFields);

  await writeJRBuild(file("jr"));
  async function rejectBundle(reason: RegExp) {
    const out = file("app.install.mjs");
    await assert.rejects(bundle(out, { directory: file("app"), jr: file("jr") }), reason);
    await assert.rejects(lstat(out), { code: "ENOENT" });
    assert.equal(await readFile(lock, "utf8"), saved);
    const selected = await selectDependency(app, "dict", source);
    assert.equal(await readFile(join(dirname(selected.file), "schema.sql"), "utf8"), sql);
  }
  return { cached: cached.file, doc, rejectBundle };
}

test("大锁能恢复恰好 1 MiB 的缓存清单，补入资源后超限的发行快照不能打包", async t => {
  const note = "x".repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify({ ...dictionary, note: "" })));
  const { cached, rejectBundle } = await snapshotFixture(t, { note });
  assert.equal((await stat(cached)).size, 1024 * 1024);
  await rejectBundle(/发行快照清单.*jr\.yaml.*1 MiB/);
});

test("缓存清单可展开，发行快照补入资源后展开超限则不发布", async t => {
  // 长键随每个数组元素重复计费。用接收方核对临界样本，不依赖快照目录名或剩余预算的精确值。
  const catalog = { ["x".repeat(8195)]: Array(1021).fill(0) };
  const { doc, rejectBundle } = await snapshotFixture(t, { catalog });
  assert.throws(() => expandManifest({ ...doc, resources: ["schema.sql"] }), /清单展开超限/);
  await rejectBundle(/发行快照清单.*jr\.yaml.*清单展开超限/);
});

test("根锁条目与 package 或其他发行来源冲突时拒绝交付", async t => {
  const { app, file } = await fixture(t);
  for (const [dict, reason] of [
    [{ package: "dictionary" }, /未声明或冲突的发行依赖 dict/],
    [file("other/jr.yaml"), /dict：来源已变化/],
  ] as const) {
    await writeFile(app, JSON.stringify({ plugins: { dict } }));
    await assert.rejects(stageReleases(file("app"), file("stage")), reason);
  }
});

test("根声明改写后仍保留原发行地址的，须显式改为直接声明", async t => {
  const { app, file, origin } = await fixture(t);
  await writeFile(app, JSON.stringify({ defs: { provider: origin }, plugins: { dict: "$/defs/provider" } }));
  await assert.rejects(stageReleases(file("app"), file("stage")), /仍保留发行来源/);
});

test("不接受缺失的缓存锁，也不从原发行源或内容仓补齐制品", async t => {
  const { app, file } = await fixture(t);
  const root = await readAll(app);
  const { file: installed } = await selectDependency(app, "dict", root.refs.dict);
  const provider = await readAll(installed);
  const child = await selectDependency(installed, "engine", provider.refs.engine);
  const childArtifact = join(dirname(child.file), "engine.mjs");
  await unlink(childArtifact);
  await assert.rejects(stageReleases(file("app"), file("missing")), /engine\.mjs 缺失/);
  // 替换目录项，不修改与内容仓共享的 inode。
  await writeFile(childArtifact, "changed", { flag: "wx" });
  await assert.rejects(stageReleases(file("app"), file("changed")), /engine\.mjs 摘要不符/);
  await unlink(childArtifact);
  await writeFile(childArtifact, "export default () => 'engine';\n", { flag: "wx" });
  await unlink(join(dirname(installed), "jr.lock"));
  await assert.rejects(stageReleases(file("app"), file("lock-missing")), /jr\.lock 缺失或内容不符/);
});

test("发行制品不能占用生成的快照记录或子依赖目录", async t => {
  for (const path of ["Release.json", ".dependencies/" + hash("sha256", "engine") + "/words"]) {
    await t.test(path, async t => {
      const { file } = await fixture(t, { [path]: "conflicting artifact" });
      await assert.rejects(stageReleases(file("app"), file("stage")), /制品路径(?:重复|冲突)/);
    });
  }
});
