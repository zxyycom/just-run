// node tests/distribution/runtime-version.integration.ts <A.mjs 绝对路径> <B.mjs 绝对路径> [预期版本 A 预期版本 B]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { copyFile, mkdir, mkdtempDisposable, readFile, realpath, rename, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { object } from "../../plugins/contracts/model.ts";
import { readDescription } from "../../plugins/declarations/artifact.ts";

const [a, b, ...versions] = process.argv.slice(2);
assert(a && b && isAbsolute(a) && isAbsolute(b) && (versions.length === 0 || versions.length === 2),
  "请传入两版已构建的 JR 单文件绝对路径；预期版本须成对提供");
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-runtime-"));
const root = await realpath(lab.path);
const at = (path: string) => join(root, path);
for (const dir of ["home", "app", "author"]) await mkdir(at(dir));
const env = {
  SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: "global-jr", JR_HOME: at("state"),
  HOME: at("home"), USERPROFILE: at("home"), TMPDIR: root, TEMP: root, TMP: root,
};

// 以构建时传入的版本为准，未指定时对照独立制品的公开描述。不能从 check 回填预期。
async function standalone(file: string, alias: string, expectedVersion?: string) {
  const entry = at(alias + ".mjs");
  await copyFile(file, entry);
  const description = await readDescription(entry, "global-jr", []);
  assert(description?.provider === "just-run", file + " 缺少 JR 根描述");
  const version = expectedVersion ?? description.version;
  assert.equal(description.version, version, file + " 根描述与预期构建版本不符");
  function invoke(code: number, ...args: string[]) {
    const { error, status, stdout, stderr } = spawnSync(process.execPath, ["--no-global-search-paths", entry, ...args], {
      cwd: at("app"), env, encoding: "utf8", windowsHide: true, timeout: 15_000,
    });
    if (error) throw error;
    assert.equal(status, code, [version, ...args].join(" ") + "\n" + stdout + stderr);
    assert.equal(code ? stdout : stderr, "");
    return code ? stderr : stdout;
  }
  const jr = (...args: string[]): unknown => JSON.parse(invoke(0, ...args));
  return { entry, version, alias, jr, descriptionBytes: description.total, reject: (...args: string[]) => invoke(1, ...args) };
}

const left = await standalone(a, "left", versions[0]);
const right = await standalone(b, "right", versions[1]);
assert.equal(new Set([left.version, right.version, "0.1.0"]).size, 3, "两版 JR 应互异且均非旧版 0.1.0");
const plugins: Record<string, string> = {};
const app = { name: "app", version: "1.7.0", plugins, exports: { actions: { echo: "./echo.mjs" } } };
const manifest = at("app/jr.yaml");
const lock = at("app/jr.lock");
const loaded = at("app/loaded");
const echo = (name: string) => `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(loaded)}, "${name}");
export default value => value;`;
await writeFile(loaded, "");
await writeFile(at("app/echo.mjs"), echo("app"));

// 两版各自接入一个匹配的本地发行件，保留同一份真实锁和缓存，再移开作者目录。
for (const { alias, entry, version, jr } of [left, right]) {
  const code = echo(alias);
  await writeFile(at("author/" + alias + ".mjs"), code);
  await writeFile(at("author/" + alias + ".yaml"), JSON.stringify({
    name: alias, version: "2.0.0", runtime: version, exports: { actions: { echo: "echo.mjs" } },
    artifacts: { default: { "echo.mjs": { url: "./" + alias + ".mjs", sha256: hash("sha256", code) } } },
  }));
  plugins[alias] = "../author/" + alias + ".yaml";
  await writeFile(manifest, JSON.stringify(app));
  const check = jr("check");
  assert.partialDeepStrictEqual(check, { ok: true, node: process.versions.node, jr: version, entry });
  assert(object(check) && typeof check.required === "string" && check.required && !("readme" in check));
  jr("update", alias, "--in", ".");
}
await rename(at("author"), at("retired"));
const saved = await readFile(lock, "utf8");
assert.partialDeepStrictEqual(JSON.parse(saved), {
  plugins: { left: { runtime: left.version }, right: { runtime: right.version } },
});
for (const [host, other] of [[left, right], [right, left]]) {
  const { version, alias, jr, reject } = host;
  async function run(target: string, expected: string | { file: string; runtime: string }) {
    assert.equal(await readFile(loaded, "utf8"), "", "只读诊断不应初始化模块");
    if (typeof expected !== "string") {
      const message = reject("run", target, "hello");
      assert(message.includes(expected.file) && message.includes(" runtime") && message.includes("要求 Just Run " + expected.runtime)
        && message.includes("当前 " + version), message);
      assert.equal(await readFile(loaded, "utf8"), "", target + " 不应在拒绝前加载");
    } else {
      assert.deepEqual(jr("run", target, "hello"), [{ id: "default", result: "hello" }]);
      assert.equal(await readFile(loaded, "utf8"), expected);
      await writeFile(loaded, "");
    }
  }

  // 两版都实际运行四种要求。只读输出按四份不同的清单各查一次，优先在宿主冲突时查。
  for (const [runtime, accepted] of [[version, true], [other.version, false], ["0.1.0", false], [undefined, true]] as const) {
    const text = JSON.stringify({ ...app, runtime });
    await writeFile(manifest, text);
    const observer = runtime === left.version ? right : left;
    if (host === observer) {
      const shown = jr("show", "--in", ".");
      assert(Array.isArray(shown) && shown.length === 1);
      assert.partialDeepStrictEqual(shown[0], { kind: "action", name: "echo", provider: "app" });
      assert.equal(shown[0].runtime, runtime);
      const hits = jr("search", "echo", "--in", ".", "--kind", "action");
      assert(Array.isArray(hits) && hits.length === 3);
      assert.deepEqual(Object.fromEntries(hits.map(hit => [hit.provider, hit.runtime])), {
        app: runtime, left: left.version, right: right.version,
      });
    }
    if (runtime === other.version) {
      const deps = jr("deps", "--in", ".");
      assert(Array.isArray(deps) && deps.length === 2);
      assert.deepEqual(Object.fromEntries(deps.map(dep => [dep.alias, dep.runtime])), {
        left: left.version, right: right.version,
      });
    }
    await run("echo", accepted ? "app" : { file: manifest, runtime });
    assert.equal(await readFile(manifest, "utf8"), text);
  }

  const detail = jr("deps", other.alias, "--in", ".");
  assert(object(detail) && detail.runtime === other.version && typeof detail.directory === "string");
  assert.partialDeepStrictEqual(detail.entries, [{ name: "echo", kind: "action", runtime: other.version }]);
  assert.partialDeepStrictEqual(jr("show", "echo", "--from", other.alias, "--in", "."), {
    name: other.alias + ".echo", runtime: other.version,
  });
  await run(alias + ".echo", alias);
  await run(other.alias + ".echo", { file: join(detail.directory, "jr.yaml"), runtime: other.version });
  assert.equal(await readFile(lock, "utf8"), saved);
}

// 未选项可以不兼容，但它仍须是格式正确的精确版本。
const broken: unknown = JSON.parse(saved);
assert(object(broken) && object(broken.plugins) && object(broken.plugins.right));
broken.plugins.right.runtime = "^" + right.version;
await writeFile(lock, JSON.stringify(broken));
assert.match(left.reject("show", "echo", "--from", "left", "--in", "."), /jr\.lock.*runtime/);
assert.match(left.reject("run", "left.echo", "hello"), /jr\.lock.*runtime/);
assert.equal(await readFile(loaded, "utf8"), "");

// 去掉副本的描述区，保留可执行代码。既不能读取旁边的版本，也不能借用业务项目的版本。
await rename(lock, at("broken.lock"));
await truncate(right.entry, (await stat(right.entry)).size - right.descriptionBytes);
await writeFile(at("build.json"), JSON.stringify({ name: "just-run", version: right.version }));
const local = { ...app, version: right.version, plugins: {} };
await writeFile(manifest, JSON.stringify({ ...local, runtime: right.version }));
assert.match(right.reject("check"), /宿主版本未知/);
assert.partialDeepStrictEqual(right.jr("show", "--in", "."), [{ name: "echo", runtime: right.version }]);
assert.match(right.reject("run", "echo", "hello"), /runtime.*宿主版本未知/);
assert.equal(await readFile(loaded, "utf8"), "");
await writeFile(manifest, JSON.stringify(local));
assert.deepEqual(right.jr("run", "echo", "hello"), [{ id: "default", result: "hello" }]);
assert.equal(await readFile(loaded, "utf8"), "app");
console.log(left.version + " / " + right.version + "：单文件自检、只读诊断、精确要求、混合锁和加载时机通过");
