import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { globalPins } from "../../plugins/sources/cache.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { object } from "../../plugins/contracts/model.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

const read = (path: string) => readFile(path, "utf8");
const lock = (file: string) => join(dirname(file), "jr.lock");

function plugins(document: unknown) {
  assert(object(document) && object(document.plugins));
  return document.plugins;
}

async function active(file: string, alias: string) {
  const { registry } = await loadActions(file);
  return registry.get(alias + ".mark")?.version;
}

async function localFeed(t: TestContext) {
  const lab = await projectWorkspace(t);
  const { home } = lab;
  const feed = join(home, "sources/local/stamp");
  const index = join(feed, "jr.yaml");
  const versions: Record<string, string> = {};
  async function publish(version: string, bad = false) {
    const code = "export default () => " + JSON.stringify(version);
    const dir = join(feed, version);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "main.mjs"), bad ? "wrong" : code);
    await writeFile(join(dir, "jr.yaml"), JSON.stringify({
      name: "stamp", version, exports: { actions: { mark: "main.mjs" } },
      artifacts: { default: { "main.mjs": { url: "./main.mjs", sha256: hash("sha256", code) } } },
    }));
    versions[version] = "./" + version + "/jr.yaml";
    await writeFile(index, JSON.stringify({ name: "stamp", versions }));
  }
  const consumer = (name: string, plugins: string) =>
    lab.put(name + "/jr.yaml", "# keep\nname: " + name + "\nplugins:\n" + plugins + "\nlimits: {} # note\n");
  return { lab, home, index, publish, consumer };
}

test("预取只填缓存，全局可离线启用，本地无锁不会借用全局版本", async (t) => {
  const { home, index, publish, consumer } = await localFeed(t);
  const a = await consumer("A", '  stamp: "^1.0.0" # pinned');
  await publish("1.2.3");
  await manageDependencies("install", { target: "stamp@1.2.3" }, a);
  assert(!existsSync(lock(a)) && !existsSync(join(home, "jr.lock")));
  await rename(index, index + ".offline");
  await manageDependencies("use", { target: "stamp@1.2.3" });
  await rename(index + ".offline", index);
  await assert.rejects(active(a, "stamp"), /未安装/);
  await assert.rejects(manageDependencies("install", { frozenLockfile: true }, a), /frozen-lockfile/);
  assert.equal((await globalPins()).stamp.version, "1.2.3");
});

test("按范围选最高稳定版，use 与冻结恢复沿用原锁，显式 latest 才跨主版本", async (t) => {
  const { lab, index, publish, consumer } = await localFeed(t);
  const a = await consumer("A", '  stamp: "^1.0.0" # pinned');
  const b = await consumer("B", "  marker: { project: stamp, source: local, version: '~1.2.0' }");
  for (const v of ["1.2.3", "2.0.0", "1.10.0", "1.11.0-beta.1"]) await publish(v);
  await manageDependencies("use", { target: "stamp@1.2.3" });
  await manageDependencies("install", {}, a);
  await manageDependencies("install", {}, b);
  assert.equal(await active(a, "stamp"), "1.10.0");
  assert.equal(await active(b, "marker"), "1.2.3");
  assert(!(await read(lock(a))).includes(lab.path.replaceAll("\\", "\\\\")));
  await publish("1.12.0");
  const frozen = await read(lock(a));
  await manageDependencies("use", { target: "stamp" }, a);
  assert.equal(await read(lock(a)), frozen);
  await rename(index, index + ".offline");
  await manageDependencies("use", { target: "stamp" }, a);
  assert.equal(await active(a, "stamp"), "1.10.0");
  await rename(index + ".offline", index);
  await manageDependencies("install", { frozenLockfile: true }, a);
  assert.equal(await read(lock(a)), frozen);
  await manageDependencies("update", {}, a);
  assert.equal(await active(a, "stamp"), "1.12.0");
  await manageDependencies("update", { target: "stamp", latest: true }, a);
  assert.equal(await active(a, "stamp"), "2.0.0");
  const upgraded = await read(a);
  assert.equal(plugins(parse(upgraded)).stamp, "^2.0.0");
  for (const note of ["# keep", "# pinned", "# note"]) assert(upgraded.includes(note), note);
  assert.equal(await active(b, "marker"), "1.2.3");
  assert.equal((await globalPins()).stamp.version, "1.2.3");
});

test("精确切换保留别名来源，失败不改声明或锁，移除不影响其他项目", async (t) => {
  const { publish, consumer } = await localFeed(t);
  const a = await consumer("A", '  stamp: "^1.0.0" # pinned');
  const b = await consumer("B", "  marker: { release: stamp, source: local, version: '~1.2.0' }");
  await publish("1.2.3");
  await publish("1.10.0");
  await manageDependencies("install", {}, a);
  await manageDependencies("install", {}, b);
  await manageDependencies("use", { target: "marker@1.10.0" }, b);
  assert.equal(await active(b, "marker"), "1.10.0");
  assert.deepEqual(plugins(parse(await read(b))).marker, { release: "stamp", source: "local", version: "1.10.0" });
  await publish("3.0.0", true);
  const snapshot = () => Promise.all([read(b), read(lock(b))]);
  const saved = await snapshot();
  await assert.rejects(manageDependencies("update", { latest: true }, b), /摘要不符/);
  assert.deepEqual(await snapshot(), saved);
  await assert.rejects(manageDependencies("use", { target: "marker@9.0.0" }, b), /9\.0\.0/);
  assert.deepEqual(await snapshot(), saved);
  await manageDependencies("remove", { target: "marker" }, b);
  assert.deepEqual(plugins(parse(await read(b))), {});
  assert.deepEqual(plugins(JSON.parse(await read(lock(b)))), {});
  assert.equal(await active(a, "stamp"), "1.10.0");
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

test("临时选版校验同址项目身份，允许原项目不同版本且不改锁", async (t) => {
  const { lab, home, consumer } = await localFeed(t);
  const app = await consumer("path-app", "  a: ../feed.yaml");
  const target = join(lab.path, "feed.yaml");
  async function publishCommand(name: string, version: string) {
    const code = "console.log(" + JSON.stringify(name + "@" + version) + ");";
    await writeFile(join(lab.path, "show.mjs"), code);
    await writeFile(target, JSON.stringify({
      name, version, exports: { cli: { show: "show.mjs" } },
      artifacts: { default: { "show.mjs": { url: "./show.mjs", sha256: hash("sha256", code) } } },
    }));
  }
  function show(version: string) {
    const args = ["exec", "--in", ".", "--version", version, "--from", "a", "--", "show"];
    const result = spawnSync(process.execPath, [sourceLauncher, ...args], {
      cwd: dirname(app), encoding: "utf8", windowsHide: true, timeout: 15_000,
      env: { JR_HOME: home, JR_INVOKED_AS: "global-jr", HOME: lab.path, USERPROFILE: lab.path, SystemRoot: process.env.SystemRoot },
    });
    if (result.error) throw result.error;
    return result;
  }
  await publishCommand("A", "1.0.0");
  await manageDependencies("install", {}, app);
  const original = await read(lock(app));
  await publishCommand("B", "2.0.0");
  await manageDependencies("install", { target }, app);
  const wrong = show("2.0.0");
  assert.equal(wrong.stdout, "");
  assert.equal(wrong.status, 1, wrong.stderr);
  assert.match(wrong.stderr, /发行项目名不符.*A/);
  assert.equal(await read(lock(app)), original);
  await publishCommand("A", "1.1.0");
  await manageDependencies("install", { target }, app);
  const right = show("1.1.0");
  assert.equal(right.status, 0, right.stderr);
  assert.equal(right.stdout.trim(), "A@1.1.0");
  assert.equal(await read(lock(app)), original);
});
