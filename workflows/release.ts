// node workflows/release.ts：隔离作者目录、发行源、使用项目和本机缓存。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import { resolveRelease } from "../src/install-release.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr release-"));
const at = (path: string) => join(temp.path, path);
const env = { ...process.env, JR_HOME: at("home"), HOME: temp.path, USERPROFILE: temp.path, JR_INVOKED_AS: "global-jr" };
const cli = join(import.meta.dirname, "../src/cli.ts");
function jr(dir: string, ...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [cli, ...args], {
    cwd: at(dir), env, encoding: "utf8", windowsHide: true, stdio: "pipe",
  }));
}
const put = (path: string, value: unknown) => writeFile(at(path), JSON.stringify(value));
const lock = () => readFile(at("app/jr.lock"), "utf8");
const source = "../reg/suite/jr.yaml";
const manifest = "reg/suite/jr.yaml";
for (const dir of ["author", "reg/inner", "app"]) await mkdir(at(dir), { recursive: true });
const code = "export default x => x;";
await writeFile(at("reg/inner/mark.mjs"), code);
const inner = {
  name: "inner", version: "1.0.0", runtime: "0.1.0", exports: { actions: { mark: "mark.mjs" } },
  artifacts: { default: { "mark.mjs": { url: "./mark.mjs", sha256: hash("sha256", code) } } },
};
await put("reg/inner/jr.yaml", inner);

// 两条路径命中同一索引，锁保留各自的相对地址和版本清单。
const root = at("reg/root.yaml");
await put("reg/index.yaml", { ...inner, versions: { "1.0.0": "./inner/jr.yaml" }, plugins: { back: "./branch.yaml" } });
const pair = await resolveRelease({ ...inner, plugins: { a: "./index.yaml", b: "index.yaml" } }, root);
assert.partialDeepStrictEqual(pair.plugins, {
  a: { source: "./index.yaml", manifest: "./inner/jr.yaml" },
  b: { source: "index.yaml", manifest: "./inner/jr.yaml" },
});

// 先按索引读 index，再把它当作另一来源的版本清单。后一路的 branch 子图会回到祖先。
await put("reg/branch.yaml", { ...inner, plugins: { item: "./index.yaml" } });
await put("reg/select.yaml", { versions: { "1.0.0": "./index.yaml" } });
await assert.rejects(resolveRelease({ ...inner, plugins: { first: "./branch.yaml", second: "./select.yaml" } }, root),
  /发行依赖循环：.*select\.yaml.*index\.yaml.*branch\.yaml.*index\.yaml/);

await put("app/jr.yaml", { plugins: { tools: source } });
const input = { type: "string", minLength: 2 };
await put("author/input.json", input);
await writeFile(at("author/echo.mjs"), code);
for (const n of [1, 2]) {
  const version = n + ".0.0";
  const schema = n === 1 ? true : "./input.json";
  await put("author/jr.yaml", {
    name: "suite", description: "回显", version, runtime: "0.1.0",
    plugins: { inner: "../reg/inner/jr.yaml" }, devPlugins: { dev: "./missing.yaml" },
    exports: { actions: { echo: { module: "./echo.mjs", schema, resultSchema: schema } } },
  });
  jr("author", "build");
  jr("author", "publish", "dist", "../reg/suite");
  jr("app", n === 1 ? "install" : "update", "--project", ".");
  const pin = JSON.parse(await lock()).plugins.tools;
  assert.equal(pin.version, version);
  assert.equal(pin.runtime, "0.1.0");
  assert.equal(pin.plugins.inner.runtime, "0.1.0");
}
const info = jr("app", "plugin", "info", "--project", ".", "tools.echo");
assert.deepEqual(info.schema, input);
assert.deepEqual(info.resultSchema, input);
assert.throws(() => jr("app", "run", "tools.echo", "x"), { status: 1, stderr: /tools\.echo.*schema/ });
const saved = await lock();
const valid = parse(await readFile(at(manifest), "utf8"));
assert.deepEqual(Object.keys(valid.versions).sort(), ["1.0.0", "2.0.0"]);
for (const version of ["1.0.0", "2.0.0"]) {
  const path = valid.versions[version];
  assert(!isAbsolute(path));
  const file = resolve(dirname(at(manifest)), path);
  const snapshot = parse(await readFile(file, "utf8"));
  assert.equal(snapshot.version, version);
  assert.deepEqual(snapshot.exports.actions.echo.schema, version === "1.0.0" ? true : input);
  assert.equal(resolve(dirname(file), snapshot.plugins.inner), at("reg/inner/jr.yaml"));
  const artifact = snapshot.artifacts.default["echo.mjs"];
  assert(!isAbsolute(artifact.url));
  assert.equal(hash("sha256", await readFile(resolve(dirname(file), artifact.url))), artifact.sha256);
}
const changed = "export default () => 'changed';";
await writeFile(at("reg/suite/changed.mjs"), changed);
const current = "reg/suite/" + valid.versions[valid.version];
const snapshot = parse(await readFile(at(current), "utf8"));
const replacement = { url: "../changed.mjs", sha256: hash("sha256", changed) };
// 声明错误使用新版本，避免被同版换件检查先拦下。
const echo = valid.exports.actions.echo;
const callbacks = { "/from": { resultSchema: { type: "invalid" } } };
for (const [change, reason] of [
  [{ artifacts: { default: { "echo.mjs": replacement } } }, /同版.*摘要/],
  [{ runtime: "0.2.0" }, /runtime.*0\.2\.0/],
  [{ version: "3.0.0", exports: { actions: { echo: { ...echo, schema: "./missing.json" } } } }, /schema.*missing\.json/],
  [{ version: "3.0.0", exports: { actions: { echo: { ...echo, callbacks } } } }, /\/from.*resultSchema.*编译/],
] as const) {
  // 更新按版本索引读取快照，篡改的是实际会被选中的发行清单。
  const candidate = { ...snapshot, ...change };
  await put(current, candidate);
  await put(manifest, { ...valid, versions: { [candidate.version]: valid.versions[valid.version] } });
  assert.throws(() => jr("app", "update", "--project", "."), { status: 1, stderr: reason });
  assert.equal(await lock(), saved);
}
assert.equal(jr("app", "run", "tools.echo", "hello")[0].result, "hello");
console.log("两轮发布与项目安装：历史清单、相对传递依赖、外置 Schema、运行版本、同版换件与失败保留旧锁通过");
