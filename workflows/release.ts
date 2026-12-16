// node workflows/release.ts：隔离作者目录、发行源、使用项目和本机缓存。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr release-"));
const at = (path: string) => join(temp.path, path);
const env = { ...process.env, JR_HOME: at("home") };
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
await put("reg/inner/jr.yaml", {
  name: "inner", version: "1.0.0", runtime: "0.1.0", exports: { actions: { mark: "mark.mjs" } },
  artifacts: { default: { "mark.mjs": { url: "./mark.mjs", sha256: hash("sha256", code) } } },
});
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
  if (n === 1) jr("app", "install", source);
  else jr("app", "update", "suite", "--global");
  jr("app", n === 1 ? "install" : "update");
  const pin = JSON.parse(await lock()).plugins.tools;
  assert.equal(pin.version, version);
  assert.equal(pin.runtime, "0.1.0");
  assert.equal(pin.plugins.inner.runtime, "0.1.0");
}
assert.deepEqual(jr(".", "plugin", "list"), [], "仅有动作的本机项目不应暴露全局命令或传递依赖");
const info = jr("app", "plugin", "info", "tools.echo");
assert.deepEqual(info.schema, input);
assert.deepEqual(info.resultSchema, input);
assert.throws(() => jr("app", "run", "tools.echo", "x"), { status: 1, stderr: /tools\.echo.*schema/ });
const saved = await lock();
const valid = parse(await readFile(at(manifest), "utf8"));
const changed = "export default () => 'changed';";
await writeFile(at("reg/suite/changed.mjs"), changed);
const replacement = { url: "./changed.mjs", sha256: hash("sha256", changed) };
// 声明错误使用新版本，避免被同版换件检查先拦下。
const echo = valid.exports.actions.echo;
const callbacks = { "/from": { resultSchema: { type: "invalid" } } };
for (const [change, reason] of [
  [{ artifacts: { default: { "echo.mjs": replacement } } }, /同版.*摘要/],
  [{ runtime: "0.2.0" }, /runtime.*0\.2\.0/],
  [{ version: "3.0.0", exports: { actions: { echo: { ...echo, schema: "./missing.json" } } } }, /schema.*missing\.json/],
  [{ version: "3.0.0", exports: { actions: { echo: { ...echo, callbacks } } } }, /\/from.*resultSchema.*编译/],
] as const) {
  await put(manifest, { ...valid, ...change });
  assert.throws(() => jr("app", "update"), { status: 1, stderr: reason });
  assert.equal(await lock(), saved);
}
assert.equal(jr("app", "run", "tools.echo", "hello")[0].result, "hello");
console.log("发布与本机、项目两轮安装：相对传递依赖、外置 Schema、运行版本、同版换件与失败保留旧锁通过");
