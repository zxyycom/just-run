// node workflows/versions.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { globalPins, manageProject } from "../src/install.ts";
import { loadProject } from "../src/project.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-versions-"));
const home = process.env.JR_HOME = join(lab.path, "home");
const feed = join(home, "sources/local/stamp");
const index = join(feed, "jr.yaml");
const versions: Record<string, string> = {};
const read = (path: string) => readFile(path, "utf8");
const lock = (file: string) => join(dirname(file), "jr.lock");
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

async function consumer(name: string, plugins: string) {
  const dir = join(lab.path, name);
  await mkdir(dir);
  const file = join(dir, "jr.yaml");
  await writeFile(file, "# keep\nname: " + name + "\nplugins:\n" + plugins + "\nlimits: {} # note\n");
  return file;
}

async function active(file: string, alias: string) {
  const { registry } = await loadProject(file);
  return registry.get(alias + ".mark")?.version;
}

const a = await consumer("A", '  stamp: "^1.0.0" # pinned');
const b = await consumer("B", "  marker: { project: stamp, source: local, version: '~1.2.0' }");
for (const v of ["1.2.3", "2.0.0", "1.10.0", "1.11.0-beta.1"]) await publish(v);
await manageProject("install", { target: "stamp@1.2.3" }, a);
assert(!existsSync(lock(a)) && !existsSync(join(home, "jr.lock")));
await rename(index, index + ".offline");
await manageProject("use", { target: "stamp@1.2.3" });
await rename(index + ".offline", index);
await assert.rejects(active(a, "stamp"), /未安装/);
await assert.rejects(manageProject("install", { frozenLockfile: true }, a), /frozen-lockfile/);
await manageProject("install", {}, a);
await manageProject("install", {}, b);
assert.equal(await active(a, "stamp"), "1.10.0");
assert.equal(await active(b, "marker"), "1.2.3");
assert(!String(await read(lock(a))).includes(lab.path.replaceAll("\\", "\\\\")));
await publish("1.12.0");
const frozen = await read(lock(a));
await manageProject("use", { target: "stamp" }, a);
assert.equal(await read(lock(a)), frozen);
await rename(index, index + ".offline");
await manageProject("use", { target: "stamp" }, a);
assert.equal(await active(a, "stamp"), "1.10.0");
await rename(index + ".offline", index);
await manageProject("install", { frozenLockfile: true }, a);
assert.equal(await read(lock(a)), frozen);
await manageProject("update", {}, a);
assert.equal(await active(a, "stamp"), "1.12.0");
await manageProject("update", { target: "stamp", latest: true }, a);
assert.equal(await active(a, "stamp"), "2.0.0");
const upgraded = await read(a);
assert.match(upgraded, /stamp: "\^2\.0\.0" # pinned/);
for (const note of ["# keep", "# note"]) assert(upgraded.includes(note), note);
assert.equal(await active(b, "marker"), "1.2.3");
assert.equal((await globalPins()).stamp.version, "1.2.3");
console.log("按来源离线启用、无锁隔离、范围选版、冻结恢复、约束内更新和显式跨版通过。");

await manageProject("use", { target: "marker@1.10.0" }, b);
assert.equal(await active(b, "marker"), "1.10.0");
assert.deepEqual(parse(await read(b)).plugins.marker, { project: "stamp", source: "local", version: "1.10.0" });
await publish("3.0.0", true);
const snapshot = () => Promise.all([read(b), read(lock(b))]);
const saved = await snapshot();
await assert.rejects(manageProject("update", { latest: true }, b), /摘要不符/);
await assert.rejects(manageProject("use", { target: "marker@9.0.0" }, b), /9\.0\.0/);
assert.deepEqual(await snapshot(), saved);
await manageProject("remove", { target: "marker" }, b);
assert.deepEqual(parse(await read(b)).plugins, {});
assert.deepEqual(JSON.parse(await read(lock(b))).plugins, {});
assert.equal(await active(a, "stamp"), "2.0.0");
assert.equal((await globalPins()).stamp.version, "1.2.3");
console.log("别名精确切换、失败保留声明和锁、按项目移除通过。");

// 同一清单地址先后发布两个项目，且两者都导出 show。按路径命中缓存不代表项目相同。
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
  const cli = join(import.meta.dirname, "../src/cli.ts");
  const result = spawnSync(process.execPath, [cli, "--version", "a@" + version, "a.show"], {
    cwd: dirname(app), encoding: "utf8", windowsHide: true, timeout: 15_000,
    env: { JR_HOME: home, JR_INVOKED_AS: "jr", HOME: lab.path, USERPROFILE: lab.path, SystemRoot: process.env.SystemRoot },
  });
  if (result.error) throw result.error;
  return result;
}
await publishCommand("A", "1.0.0");
await manageProject("install", {}, app);
const original = await read(lock(app));
await publishCommand("B", "2.0.0");
await manageProject("install", { target }, app);
const wrong = show("2.0.0");
assert.equal(wrong.stdout, "");
assert.equal(wrong.status, 1, wrong.stderr);
assert.match(wrong.stderr, /发行项目名不符.*A/);
await publishCommand("A", "1.1.0");
await manageProject("install", { target }, app);
const right = show("1.1.0");
assert.equal(right.status, 0, right.stderr);
assert.equal(right.stdout.trim(), "A@1.1.0");
assert.equal(await read(lock(app)), original);
console.log("显式选版拒绝同址异名项目，允许原项目的其他版本且不改锁。");
