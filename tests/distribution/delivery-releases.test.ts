import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { main } from "../../plugins/delivery/install.ts";
import { bundle, collectBundle } from "../../plugins/delivery/bundle.ts";
import { stageReleases } from "../../plugins/delivery/releases.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { isStringArray, object } from "../../plugins/contracts/model.ts";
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
    const artifacts: Record<string, { url: string; sha256: string }> = {};
    for (const [target, bytes] of Object.entries(files)) {
      const url = "origin/" + target;
      await put("feed/" + path + "/" + url, bytes);
      artifacts[target] = { url, sha256: hash("sha256", bytes) };
    }
    return put("feed/" + path + "/jr.yaml", { ...metadata, artifacts: { default: artifacts } });
  }
  await release("child", {
    name: "engine", version: "2.0.0", source: "author",
    exports: { actions: { token: "./engine.mjs" }, custom: extension },
  }, { "engine.mjs": "export default () => 'engine';\n" });
  const origin = await release("parent", {
    name: "dictionary", version: "1.2.3", description: "查词", defaultAction: "query", defaultService: "reading",
    settings, plugins: { engine: { module: "../child/jr.yaml", config: extension } },
    exports: { actions: { query: { module: "./lookup.mjs#lookup", schema: "./query.json" } }, services: { reading: service } },
  }, { "lookup.mjs": query, "schema.sql": sql, "query.json": JSON.stringify(schema), ...extra });
  const app = await put("app/jr.yaml", {
    name: "reader", version: "1.0.0", deliveryPortable: true, plugins: { dict: origin },
  });
  await manageDependencies("install", {}, app);
  return { app, origin, file, put, home };
}

test("通用应用包安装后从发行快照读取 SQL，无需源项目、发行源或作者缓存", async t => {
  const { app, file, put, home } = await fixture(t);
  await writeJRBuild(file("jr"), { portable: true });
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
  const installed: unknown = JSON.parse(await readFile(file("installed/manifest.json"), "utf8"));
  assert.partialDeepStrictEqual(installed, { format: 2, platform: "any" });

  const project = await readAll(file("installed/project/jr.yaml"));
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
  const metadata: unknown = JSON.parse(await readFile(join(dirname(provider.file), "release.json"), "utf8"));
  assert.deepEqual(metadata, {
    name: "dictionary", version: "1.2.3", platform: "default",
    files: { "lookup.mjs": hash("sha256", query), "query.json": hash("sha256", JSON.stringify(schema)), "schema.sql": hash("sha256", sql) },
  });
  assert.match(String(provider.refs.engine), /^\.\/\.dependencies\/.+\/jr\.yaml$/);
  assert.deepEqual(provider.plugins.engine, { module: provider.refs.engine, config: extension });
  const engine = await selectDependency(provider.file, "engine", provider.refs.engine);
  const { doc } = await readAll(engine.file);
  // 要移除锁里的发行地址，不能顺带删掉作者同名的顶层数据。
  assert.partialDeepStrictEqual(doc, { version: "2.0.0", source: "author" });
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

test("开发发行绑定按选择快照，不改写同名动作、其他绑定或源锁", async t => {
  const { file, put, origin } = await fixture(t);
  await writeJRBuild(file("jr"));
  const options = { module: "literal", locales: ["en", "zh"] };
  const root = {
    name: "reader", version: "1.0.0",
    plugins: { dict: { module: origin, dev: true, options }, local: "./local.yaml" },
    exports: { actions: { dict: "./own.yaml" } },
  };
  await put("app/jr.yaml", root);
  await put("app/local.yaml", { name: "local" });
  const request = "run: {$input: {}}";
  await put("app/own.yaml", request);
  await rename(file("feed"), file("offline"));
  const lock = await readFile(file("app/jr.lock"), "utf8");
  const app = { directory: file("app"), jr: file("jr") };
  await collectBundle(file("excluded"), app);
  assert.equal((await readAll(file("excluded/project/jr.yaml"))).plugins.dict, undefined);
  await assert.rejects(lstat(file("excluded/project/.jr-releases")), { code: "ENOENT" });
  await collectBundle(file("included"), { ...app, bindings: { dict: "include" } });
  const included = await readAll(file("included/project/jr.yaml"));
  assert.match(String(included.refs.dict), /^\.\/\.jr-releases\//);
  assert.deepEqual(included.plugins.dict, { module: included.refs.dict, options });
  assert.equal(included.refs.local, "./local.yaml");
  assert.deepEqual(included.actions, root.exports.actions);
  assert.equal(await readFile(file("included/project/own.yaml"), "utf8"), request);
  const provider = await selectDependency(included.file, "dict", included.refs.dict);
  assert.equal(await readFile(join(dirname(provider.file), "lookup.mjs"), "utf8"), query);

  await put("app/jr.yaml", { ...root, exports: { cli: { lookup: "dict#cli/lookup" } } });
  await assert.rejects(collectBundle(file("required"), app), /exports\.cli.*bindings\.dict.*include/);
  assert.equal(await readFile(file("app/jr.lock"), "utf8"), lock);
});

test("大锁能恢复恰好 1 MiB 的缓存清单，补入资源后超限的发行快照不能打包", async t => {
  const { put, file } = await projectWorkspace(t);
  const source = "../feed/jr.yaml";
  const app = await put("app/jr.yaml", { name: "reader", version: "1.0.0", plugins: { dict: source } });
  await put("feed/lookup.mjs", query);
  await put("feed/schema.sql", sql);
  const artifacts = {
    "lookup.mjs": { url: "lookup.mjs", sha256: hash("sha256", query) },
    "schema.sql": { url: "schema.sql", sha256: hash("sha256", sql) },
  };
  const dictionary = {
    name: "dictionary", version: "1.0.0", plugins: {}, exports: { actions: { query: "./lookup.mjs#lookup" }, cli: {} },
  };
  const note = "x".repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify({ ...dictionary, note: "" })));
  const dict = { ...dictionary, source, platform: "default", artifacts, manifestFields: { note } };
  const saved = JSON.stringify({ plugins: { dict } });
  const lock = await put("app/jr.lock", saved);
  await manageDependencies("install", { frozenLockfile: true }, app);
  const cached = await selectDependency(app, "dict", source);
  assert.equal((await stat(cached.file)).size, 1024 * 1024);

  await writeJRBuild(file("jr"));
  const out = file("app.install.mjs");
  await assert.rejects(bundle(out, { directory: file("app"), jr: file("jr") }), /发行快照清单.*jr\.yaml.*1 MiB/);
  await assert.rejects(lstat(out), { code: "ENOENT" });
  assert.equal(await readFile(lock, "utf8"), saved);
  const selected = await selectDependency(app, "dict", source);
  assert.equal(await readFile(join(dirname(selected.file), "schema.sql"), "utf8"), sql);
});

test("根锁条目不能替代缺失或改变的声明，改写后不得残留发行地址", async t => {
  const { app, file, origin } = await fixture(t);
  for (const [manifest, reason] of [
    [{ plugins: {} }, /未声明或冲突的发行依赖 dict/],
    [{ plugins: { dict: { package: "dictionary" } } }, /未声明或冲突的发行依赖 dict/],
    [{ plugins: { dict: file("other/jr.yaml") } }, /dict：来源已变化/],
    [{ defs: { provider: origin }, plugins: { dict: "$/defs/provider" } }, /仍保留发行来源/],
  ] as const) {
    await writeFile(app, JSON.stringify(manifest));
    await assert.rejects(stageReleases(file("app"), file("stage")), reason);
    await assert.rejects(lstat(file("stage")), { code: "ENOENT" });
  }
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
  await writeFile(childArtifact, "export default () => 'edited';\n", { flag: "wx" });
  await assert.rejects(stageReleases(file("app"), file("changed")), /engine\.mjs 摘要不符/);
  await unlink(childArtifact);
  await writeFile(childArtifact, "export default () => 'engine';\n", { flag: "wx" });
  await unlink(join(dirname(installed), "jr.lock"));
  await assert.rejects(stageReleases(file("app"), file("lock-missing")), /jr\.lock 缺失或内容不符/);
});

test("发行制品不能占用快照记录的同名路径", async t => {
  const { file } = await fixture(t, { "Release.json": "conflicting artifact" });
  await assert.rejects(stageReleases(file("app"), file("stage")), /制品路径重复/);
  await assert.rejects(lstat(file("stage")), { code: "ENOENT" });
});
