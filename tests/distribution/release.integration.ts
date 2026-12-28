// node tests/distribution/release.integration.ts：隔离作者目录、发行源、使用项目和本机缓存。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { glob, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parse } from "yaml";
import { object } from "../../plugins/contracts/model.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr release-"));
const at = (path: string) => join(temp.path, path);
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: "global-jr", JR_HOME: join(temp.path, "home"),
  HOME: temp.path, USERPROFILE: temp.path, TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path,
};
function jr(dir: string, ...args: string[]): unknown {
  return JSON.parse(execFileSync(process.execPath, [cli, ...args], {
    cwd: at(dir), env, timeout: 45_000, encoding: "utf8", windowsHide: true, stdio: "pipe",
  }));
}
const put = (path: string, value: unknown) => writeFile(at(path), JSON.stringify(value));
const lock = () => readFile(at("app/jr.lock"), "utf8");
const source = "../reg/suite/jr.yaml";
const manifest = "reg/suite/jr.yaml";
for (const dir of ["author", "reg/inner", "app"]) await mkdir(at(dir), { recursive: true });
// 不用启动器的清单读取逻辑生成预期；业务项目、插件和 JR 各有版本。
const host: unknown = parse(await readFile(new URL("../../jr.yaml", import.meta.url), "utf8"));
assert(object(host) && typeof host.version === "string");
const runtime = host.version;
const incompatible = runtime === "0.1.0" ? "0.2.0" : "0.1.0";
const code = "export default x => x;";
await writeFile(at("reg/inner/mark.mjs"), code);
const inner = {
  name: "inner", version: "1.0.0", runtime, exports: { actions: { mark: "mark.mjs" } },
  artifacts: { default: { "mark.mjs": { url: "./mark.mjs", sha256: hash("sha256", code) } } },
};
await put("reg/inner/jr.yaml", inner);

// 同时声明源码依赖。恢复发行件时要识别引用的精确版本，但不要求源码也能在此宿主上运行。
await put("app/local.yaml", { defs: { required: incompatible }, runtime: "$/defs/required" });
await put("app/jr.yaml", { version: "1.7.0", plugins: { tools: source, local: "./local.yaml" } });
assert.partialDeepStrictEqual(jr("app", "check"), { ok: true, node: process.versions.node, jr: runtime });
const input = { type: "string", minLength: 2 };
const extra = { commands: [null, "abc", false, 0], raw: { $ref: "#/defs/not-jr" }, file: "./absent.yaml#/data" };
await put("author/input.json", input);
await writeFile(at("author/echo.mjs"), code);
for (const n of [1, 2]) {
  const version = n + ".0.0";
  const schema = n === 1 ? true : "./input.json";
  await put("author/jr.yaml", {
    name: "suite", description: "回显", version, runtime,
    capabilities: extra, deployment: { local: true }, buildRuntime: {}, buildWorkers: {}, commands: { local: "./local.yaml" },
    plugins: { inner: { module: "../reg/inner/jr.yaml", dev: false, config: extra }, dev: { module: "./missing.yaml", dev: true } },
    exports: { custom: { echo: extra }, nullable: null, actions: { echo: { module: "./echo.mjs", schema, resultSchema: schema, extra } } },
  });
  jr("author", "build");
  jr("author", "publish", "dist", "../reg/suite");
  jr("app", n === 1 ? "install" : "update", "--in", ".");
  assert.partialDeepStrictEqual(JSON.parse(await lock()), {
    plugins: { tools: { version, runtime, plugins: { inner: { runtime } } } },
  });
}
await rename(at("author"), at("retired"));
const info = jr("app", "show", "--in", ".", "echo", "--from", "tools");
assert(object(info));
assert.deepEqual(info.schema, input);
assert.deepEqual(info.resultSchema, input);
assert.throws(() => jr("app", "run", "tools.echo", "x"), { status: 1, stderr: /tools\.echo.*schema/ });
const saved = await lock();
const valid: unknown = parse(await readFile(at(manifest), "utf8"));
assert(object(valid) && valid.version === "2.0.0" && object(valid.versions));
function checkRelease(doc: Record<string, unknown>, file: string) {
  assert.deepEqual(doc.capabilities, extra);
  assert(object(doc.exports));
  assert.deepEqual(doc.exports.custom, { echo: extra });
  assert.equal(doc.exports.nullable, null);
  assert(object(doc.plugins) && object(doc.plugins.inner) && typeof doc.plugins.inner.module === "string");
  assert.deepEqual(doc.plugins, { inner: { module: doc.plugins.inner.module, config: extra } });
  assert.equal(resolve(dirname(file), doc.plugins.inner.module), at("reg/inner/jr.yaml"));
  for (const key of ["deployment", "buildRuntime", "buildWorkers", "commands"]) assert(!Object.hasOwn(doc, key), key);
}
checkRelease(valid, at(manifest));
const versions = valid.versions;
assert.deepEqual(Object.keys(versions).sort(), ["1.0.0", "2.0.0"]);
async function checkSnapshot(version: string, schema: unknown) {
  const path = versions[version];
  assert(typeof path === "string" && !isAbsolute(path));
  const feed = dirname(at(manifest));
  const file = resolve(feed, path);
  assert(file.startsWith(feed + sep), "只能改动临时发行目录内的版本清单");
  const snapshot: unknown = parse(await readFile(file, "utf8"));
  assert(object(snapshot) && snapshot.version === version && object(snapshot.exports) && object(snapshot.exports.actions));
  const echo = snapshot.exports.actions.echo;
  assert(object(echo));
  assert.deepEqual(echo.schema, schema);
  assert.deepEqual(echo.resultSchema, schema);
  assert.deepEqual(echo.extra, extra);
  assert(!Object.hasOwn(snapshot, "versions"));
  checkRelease(snapshot, file);
  assert(object(snapshot.artifacts) && object(snapshot.artifacts.default));
  const artifact = snapshot.artifacts.default["echo.mjs"];
  assert(object(artifact) && typeof artifact.url === "string" && !isAbsolute(artifact.url));
  assert.equal(hash("sha256", await readFile(resolve(dirname(file), artifact.url))), artifact.sha256);
  return { path, file, snapshot, echo };
}
await checkSnapshot("1.0.0", true);
const { path, file, snapshot, echo } = await checkSnapshot("2.0.0", input);
assert.deepEqual(valid.exports, snapshot.exports);
const changed = "export default () => 'changed';";
await writeFile(at("reg/suite/changed.mjs"), changed);
const replacement = { url: "../changed.mjs", sha256: hash("sha256", changed) };
// 声明错误使用新版本，避免被同版换件检查先拦下。
const callbacks = { "/from": { resultSchema: { type: "invalid" } } };
for (const [change, reason] of [
  [{ artifacts: { default: { "echo.mjs": replacement } } }, /同版.*摘要/],
  [{ version: "3.0.0", runtime: incompatible }, /runtime.*要求.*当前/],
  [{ version: "3.0.0", exports: { actions: { echo: { ...echo, schema: "./missing.json" } } } }, /schema.*missing\.json/],
  [{ version: "3.0.0", exports: { actions: { echo: { ...echo, callbacks } } } }, /\/from.*resultSchema.*编译/],
] as const) {
  // 更新按版本索引读取快照，篡改的是实际会被选中的发行清单。
  const candidate = { ...snapshot, ...change };
  await writeFile(file, JSON.stringify(candidate));
  const version = "version" in change ? change.version : valid.version;
  await put(manifest, { ...valid, versions: { [version]: path } });
  assert.throws(() => jr("app", "update", "--in", "."), { status: 1, stdout: "", stderr: reason });
  assert.equal(await lock(), saved);
}
// 新版本只有下游的要求不匹配，不能把不兼容的传递依赖写进锁。
await put("reg/inner/jr.yaml", { ...inner, version: "2.0.0", runtime: incompatible });
await writeFile(file, JSON.stringify({ ...snapshot, version: "3.0.0" }));
await put(manifest, { ...valid, versions: { "3.0.0": path } });
const incompatibleChild = { status: 1, stdout: "", stderr: /inner[/\\]jr\.yaml runtime.*要求.*当前/ };
assert.throws(() => jr("app", "update", "--in", "."), incompatibleChild);
assert.equal(await lock(), saved);
assert.deepEqual(jr("app", "run", "tools.echo", "hello"), [{ id: "default", result: "hello" }]);
// 从作者目录安装也要在固定本机发行版前拒绝同一个下游冲突。
assert.throws(() => jr("retired", "install", "."), incompatibleChild);
for await (const saved of glob("authors/**/jr.yaml", { cwd: env.JR_HOME })) {
  assert.fail("不兼容的安装不应留下本机发行清单：" + saved);
}
console.log("两轮发布与项目安装：历史清单、相对传递依赖、外置 Schema、运行版本、同版换件与失败保留旧锁通过");
