import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { parse } from "yaml";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { exec } from "../../plugins/manager/index.ts";
import { openActions } from "../../plugins/runtime/actions.ts";
import { declaredPins, globalPins } from "../../plugins/sources/cache.ts";
import { readDependencies } from "../../plugins/sources/dependencies.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { projectWorkspace } from "../support/workspace.ts";

const read = (path: string) => readFile(path, "utf8");

async function snapshot(file: string) {
  return { declaration: await read(file), lock: await read(join(dirname(file), "jr.lock")) };
}

async function localFeed(t: TestContext) {
  const lab = await projectWorkspace(t);
  const feed = join(lab.home, "sources/local/stamp");
  const index = join(feed, "jr.yaml");
  const versions: Record<string, string> = {};
  async function publish(...releases: string[]) {
    for (const version of releases) {
      const code = "export default () => " + JSON.stringify(version);
      const dir = join(feed, version);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "main.mjs"), code);
      await writeFile(join(dir, "jr.yaml"), JSON.stringify({
        name: "stamp", version, exports: { actions: { mark: "main.mjs" } },
        artifacts: { default: { "main.mjs": { url: "./main.mjs", sha256: hash("sha256", code) } } },
      }));
      versions[version] = "./" + version + "/jr.yaml";
    }
    await writeFile(index, JSON.stringify({ name: "stamp", versions }));
  }
  return { ...lab, publish, feed, index };
}

test("预取只填缓存，全局可离线启用，本地无锁不会借用全局版本", async t => {
  const { put, home, file, publish, index } = await localFeed(t);
  const declaration = "plugins: {stamp: ^1.0.0}";
  const app = await put("app/jr.yaml", declaration);
  await publish("1.2.3");
  await manageDependencies("install", { target: "stamp@1.2.3" }, app);
  assert.equal(await read(app), declaration);
  assert(!existsSync(file("app/jr.lock")) && !existsSync(join(home, "jr.lock")));
  await rename(index, index + ".offline");
  await manageDependencies("use", { target: "stamp@1.2.3" });
  assert.equal((await globalPins()).stamp.version, "1.2.3");
  await rename(index + ".offline", index);
  const { refs } = await readDependencies(app);
  await assert.rejects(selectDependency(app, "stamp", refs.stamp), /stamp.*未安装/);
  await assert.rejects(manageDependencies("install", { frozenLockfile: true }, app), /frozen-lockfile/);
});

test("按范围选最高稳定版，已有更新缓存时 use 和冻结恢复仍沿用原锁，latest 才跨主版本", async t => {
  const { put, file, path, home, publish, index } = await localFeed(t);
  const app = await put("app/jr.yaml", "plugins:\n  stamp: ^1.0.0 # pinned\nlimits: {} # keep\n");
  const lock = file("app/jr.lock");
  const version = async () => (await declaredPins(await readDependencies(app))).stamp.version;
  await publish("1.2.3", "2.0.0", "1.10.0", "1.11.0-beta.1");
  await manageDependencies("install", {}, app);
  assert.equal(await version(), "1.10.0");
  const frozen = await read(lock);
  assert(!frozen.includes(path.replaceAll("\\", "\\\\")));

  await publish("1.12.0");
  await manageDependencies("use", { target: "stamp@1.12.0" });
  assert.equal((await globalPins()).stamp.version, "1.12.0");
  const globalLock = await read(join(home, "jr.lock"));
  await rename(index, index + ".offline");
  await manageDependencies("use", { target: "stamp" }, app);
  assert.equal(await read(lock), frozen);
  await rename(index + ".offline", index);
  const restored = await manageDependencies("install", { frozenLockfile: true }, app);
  assert.partialDeepStrictEqual(restored, { releases: [{ alias: "stamp", version: "1.10.0" }] });
  assert.equal(await read(lock), frozen);

  await manageDependencies("update", {}, app);
  assert.equal(await version(), "1.12.0");
  await manageDependencies("update", { target: "stamp", latest: true }, app);
  assert.equal(await version(), "2.0.0");
  const upgraded = await read(app);
  assert.deepEqual(parse(upgraded), { plugins: { stamp: "^2.0.0" }, limits: {} });
  assert(upgraded.includes("# pinned") && upgraded.includes("# keep"));
  assert.equal(await read(join(home, "jr.lock")), globalLock);
});

test("精确降版保留别名来源；摘要或精确版不符不改声明和锁，移除不影响共享缓存", async t => {
  const { publish, put, feed, cleanup } = await localFeed(t);
  const a = await put("A/jr.yaml", "plugins: {reader: {project: stamp, version: '~1.2.0'}}");
  const b = await put("B/jr.yaml", "plugins: {marker: {release: stamp, source: local, version: ^1.10.0}}");
  await publish("1.2.3", "1.10.0");
  await manageDependencies("install", {}, a);
  assert.equal((await declaredPins(await readDependencies(a))).reader.version, "1.2.3");
  await manageDependencies("install", {}, b);
  assert.equal((await declaredPins(await readDependencies(b))).marker.version, "1.10.0");
  await manageDependencies("use", { target: "marker@1.2.3" }, b);
  const saved = await snapshot(b);
  assert.deepEqual(parse(saved.declaration), { plugins: {
    marker: { release: "stamp", source: "local", version: "1.2.3" },
  } });
  assert.partialDeepStrictEqual(JSON.parse(saved.lock), { plugins: { marker: { version: "1.2.3" } } });

  await publish("3.0.0");
  await writeFile(join(feed, "3.0.0/main.mjs"), "wrong");
  await assert.rejects(manageDependencies("update", { latest: true }, b), /摘要不符/);
  assert.deepEqual(await snapshot(b), saved);
  await assert.rejects(manageDependencies("use", { target: "marker@1.2.3+other" }, b), /没有满足 1\.2\.3\+other 的版本/);
  assert.deepEqual(await snapshot(b), saved);
  await manageDependencies("remove", { target: "marker" }, b);
  const removed = await snapshot(b);
  assert.deepEqual(parse(removed.declaration), { plugins: {} });
  assert.deepEqual(JSON.parse(removed.lock), { plugins: {} });
  const actions = await openActions(a);
  cleanup.defer(() => actions.close());
  assert.equal(await actions.call("reader.mark", null), "1.2.3");
});

test("完整列表校验显式选版，不枚举私有依赖或扩大点名范围", async t => {
  const { put } = await projectWorkspace(t);
  await put("book.yaml", { version: "1.0.0", exports: { actions: { count: "./count.mjs" } } });
  const app = await put("app/jr.yaml", {
    plugins: { book: "../book.yaml", unused: "../missing.yaml" },
    exports: { cli: { who: { call: "$book.count" } } },
  });
  assert.deepEqual((await listEntries(app, "book@1.0.0")).map(item => item.name), ["who"]);
  await assert.rejects(listEntries(app, "book@9.0.0"), /book@9\.0\.0.*未安装/);
  await assert.rejects(listEntries(app, "book@^1.0.0"), /book.*需要精确版本/);
  await assert.rejects(listEntries(app, "unused@1.0.0"), /unused.*找不到本地清单/);
  assert.deepEqual((await listEntries(app, "unused@1.0.0", "who", "cli")).map(item => item.name), ["who"]);
});

test("同址临时选版拒绝异名脚本，执行原项目新版且不改声明和锁", async t => {
  const { put, file } = await projectWorkspace(t);
  const app = await put("app/jr.yaml", "plugins: {a: ../feed.yaml}");
  const target = file("feed.yaml");
  const output = file("output");
  async function publish(name: string, version: string) {
    const code = 'import { appendFileSync } from "node:fs"; appendFileSync(process.argv[2], ' +
      JSON.stringify(name + "@" + version) + ");";
    await put("show.mjs", code);
    await put("feed.yaml", {
      name, version, exports: { cli: { show: "show.mjs" } },
      artifacts: { default: { "show.mjs": { url: "./show.mjs", sha256: hash("sha256", code) } } },
    });
  }
  const show = (version: string) => exec({ in: file("app"), version, from: "a", command: "show", args: [output] });
  await publish("A", "1.0.0");
  await manageDependencies("install", {}, app);
  const original = await snapshot(app);
  await publish("A", "1.1.0");
  await manageDependencies("install", { target }, app);
  assert.deepEqual(await snapshot(app), original);
  // 地址现在指向 B，按 A 的锁试用只能命中之前缓存的 A。
  await publish("B", "2.0.0");
  await manageDependencies("install", { target }, app);
  assert.deepEqual(await snapshot(app), original);
  const wrong = await show("2.0.0");
  assert.equal(wrong.stdout, "");
  assert.equal(wrong.exitCode, 1);
  assert.match(wrong.stderr, /发行项目名不符.*锁定 A.*实际 B/);
  assert(!existsSync(output));
  assert.deepEqual(await snapshot(app), original);

  const right = await show("1.1.0");
  assert.equal(right.exitCode, 0, right.stderr);
  assert.equal(await read(output), "A@1.1.0");
  assert.deepEqual(await snapshot(app), original);
});
