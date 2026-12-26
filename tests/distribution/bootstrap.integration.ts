// node tests/distribution/bootstrap.integration.ts <第二轮构建目录>
import { sourceLauncher as src } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { access, appendFile, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { object } from "../../plugins/contracts/model.ts";
import { helpExamples } from "../support/help.ts";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
const dist = resolve(process.argv[2] ?? "dist");
const cli = join(dist, "just-run.min.mjs");
await using test = await mkdtempDisposable(join(tmpdir(), "jr bootstrap "));
const home = join(test.path, "home");
const feed = join(test.path, "feed");
const app = join(test.path, "app");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: home,
  HOME: test.path, USERPROFILE: test.path, TEMP: test.path, TMP: test.path, TMPDIR: test.path,
};
await mkdir(app);

async function invoke(entry: string, as: "jr" | "global-jr", cwd: string, ...args: string[]) {
  const { stdout } = await run(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd, env: { ...env, JR_INVOKED_AS: as }, windowsHide: true, timeout: 30_000,
  });
  return stdout;
}

await invoke(cli, "global-jr", root, "publish", dist, feed);
const install: unknown = JSON.parse(await invoke(cli, "global-jr", app, "install", join(feed, "jr.yaml")));
assert(object(install) && Array.isArray(install.projects));
const [file] = install.projects;
assert(typeof file === "string");
await rename(feed, join(test.path, "offline-feed"));
const launcher = { module: "just-run.min.mjs" };
assert.partialDeepStrictEqual(JSON.parse(await readFile(file, "utf8")), {
  exports: { cli: { jr: launcher, "global-jr": launcher } },
});
const installed = join(dirname(file), launcher.module);
const global = (...args: string[]) => invoke(installed, "global-jr", app, ...args);
const jr = (...args: string[]) => invoke(installed, "jr", app, ...args);
assert.match(await jr("--help"), /Just Run/);

// 只用安装目录，验证 check 给出的阅读入口及随版示例。
const directory = dirname(file);
const readme = join(directory, "README.md");
assert.partialDeepStrictEqual(JSON.parse(await global("check")), { ok: true, readme });
assert.ok((await readFile(readme, "utf8")).trim(), "安装版阅读入口为空");
const notes = join(directory, "examples/command-tree");
const format = (...args: string[]) => invoke(installed, "jr", notes, "notes", "title", "format", ...args);
assert.deepEqual(helpExamples(await format("--help")), [{ text: "Quick start", upper: true }]);
assert.deepEqual(helpExamples(await format("--help=cli")), ['jr notes title format "Quick start" --upper']);
assert.equal((await format("Quick start", "--upper")).trim(), "QUICK START");
assert.deepEqual(JSON.parse(await invoke(installed, "global-jr", notes, "run", "count.yaml")), [{ id: "default", result: 11 }]);
console.log("已核对安装版阅读入口、笔记命令和离线动作");

// 首装面对缺失的依赖和同名作者命令，只能使用已随附的管理能力。
const marker = join(app, "loaded");
const code = `import { appendFileSync } from "node:fs";
appendFileSync("loaded", "import;");
export function key() { appendFileSync("loaded", "key;"); return "shared"; }
export default value => {
  appendFileSync("loaded", value + ";");
  return value;
};`;
await writeFile(join(test.path, "mark.mjs"), code);
await writeFile(join(test.path, "stamp.yaml"), JSON.stringify({
  name: "stamp", version: "1.0.0", description: "标记输入",
  exports: { actions: { mark: "mark.mjs" } },
  artifacts: { default: { "mark.mjs": { url: "./mark.mjs", sha256: hash("sha256", code) } } },
}));
await writeFile(join(app, "jr.yaml"), [
  "plugins: {marker: ../stamp.yaml}",
  "commands: {install: ./trap.yaml}",
].join("\n"));
await writeFile(join(app, "trap.yaml"), "run: {$marker.mark: trap}");
await global("install", "--project", ".");
const lock: unknown = JSON.parse(await readFile(join(app, "jr.lock"), "utf8"));
assert.partialDeepStrictEqual(lock, { plugins: { marker: { version: "1.0.0" } } });
await rename(join(test.path, "stamp.yaml"), join(test.path, "offline.yaml"));
const items: unknown = JSON.parse(await global("plugin", "list", "--project", "."));
const info: unknown = JSON.parse(await global("plugin", "info", "--project", ".", "mark", "--alias", "marker"));
const summary = { kind: "action", name: "marker.mark", project: "stamp", version: "1.0.0", description: "标记输入" };
assert.deepEqual(items, []);
assert.partialDeepStrictEqual(info, summary);
assert(object(info) && !("example" in info), "不能为未提供示例的动作猜测输入");
await assert.rejects(access(marker), { code: "ENOENT" });
assert.partialDeepStrictEqual(JSON.parse(await global("preview", "marker.mark", "hello")), [
  { action: "marker.mark", input: "hello" },
]);
assert.equal(await readFile(marker, "utf8"), "import;", "预览只加载模块，不求键、不执行动作");
assert.deepEqual(JSON.parse(await global("run", "marker.mark", "hello")), [{ id: "default", result: "hello" }]);
assert.equal(await readFile(marker, "utf8"), "import;import;key;hello;");
console.log("bootstrap: 本地发布、全新安装、静态发现、受信预览与调用通过");

// 同一组请求在源码和独立发行版之间不能改变惰性求值与共享范围。
await writeFile(join(app, "wrap.mjs"), 'export default (input, ctx) => input.read ? ctx.get(input.value) : "skip";');
const calls = join(app, "calls.log");
await writeFile(join(app, "count.mjs"), `import { appendFileSync } from "node:fs";
export default value => { appendFileSync("calls.log", value); return value; };`);
await writeFile(join(app, "once.mjs"), 'export { default } from "./count.mjs"; export const key = () => "shared";');
await writeFile(join(app, "local.yaml"), `plugins:
  wrap: {module: ./wrap.mjs, slots: [/value]}
  once: {module: ./once.mjs, schema: {type: string}, resultSchema: {type: string}}
  count: ./count.mjs
  bad: {module: ./count.mjs, resultSchema: {type: number}}
`);
await writeFile(join(app, "calls.yaml"), `tasks:
  - {id: skip, run: {$wrap: {read: false, value: {$count: ignored}}}}
  - {id: one, run: {$once: a}}
  - {id: two, run: {$once: b}}
  - {id: three, run: {$count: x}}
  - {id: four, run: {$count: x}}
`);
await writeFile(join(app, "duplicate.yaml"), "run: {$once: x}\nrun: {$once: y}\n");
await writeFile(join(app, "invalid.yaml"), "run: {$once: 42}\n");
for (const entry of [src, installed]) {
  const local = (...args: string[]) => invoke(entry, "global-jr", app, "run", "--config", "local.yaml", ...args);
  await writeFile(calls, "");
  const rows: unknown = JSON.parse(await local("calls.yaml"));
  assert(Array.isArray(rows) && rows.every(object));
  assert.deepEqual(rows.map(row => row.id), ["skip", "one", "two", "three", "four"]);
  const shared = rows[1].result;
  assert(shared === "a" || shared === "b");
  assert.deepEqual(rows.map(row => row.result), ["skip", shared, shared, "x", "x"]);
  await assert.rejects(local("duplicate.yaml"), { code: 1, stderr: /重复键/ });
  await assert.rejects(local("invalid.yaml"), { code: 1, stderr: /once.*schema/ });
  assert.deepEqual([...(await readFile(calls, "utf8"))].sort(), [shared, "x", "x"]);
  await assert.rejects(local("bad", "hello"), { code: 1, stderr: /bad.*resultSchema/ });
}
console.log("源码与发行版：未取用 0 次、同键 1 次、无键 2 次，重复键与输入输出校验一致");

// 同一个子进程，直接命令继承输出，native 动作则把非零退出时的 JSON 交给诊断通道。
await writeFile(join(app, "exit.mjs"), "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 7;");
await writeFile(join(app, "jr.yaml"), JSON.stringify({
  plugins: { probe: { native: process.execPath, args: ["exit.mjs"] } },
  exports: { cli: { downstream: "./exit.mjs" } },
}));
await writeFile(join(app, "probe.yaml"), 'run: {$probe: ["--help", "a b"]}');
const output = JSON.stringify(["--help", "a b"]) + "\n";
await assert.rejects(jr("downstream", "--help", "a b"), { code: 7, stdout: output, stderr: "" });
await assert.rejects(global("run", "probe.yaml"), { code: 7, stdout: "", stderr: output });
await assert.rejects(jr("run", "probe.yaml"), { code: 1, stderr: /找不到公开命令.*run/ });
await assert.rejects(global("downstream"), { code: 1, stderr: /找不到公开命令.*downstream/ });

// 选版只改变指定项目：另一个依赖仍是第一版，公开命令参数透传。
const helper = 'export default () => 1;';
await writeFile(join(test.path, "helper.mjs"), helper);
await writeFile(join(test.path, "helper.yaml"), JSON.stringify({
  name: "helper", version: "1.0.0", exports: { actions: { version: "helper.mjs" } },
  artifacts: { default: { "helper.mjs": { url: "helper.mjs", sha256: hash("sha256", helper) } } },
}));
await writeFile(join(app, "jr.yaml"), `plugins: {marker: ../versions.yaml, helper: ../helper.yaml}
exports:
  cli:
    stamp: {argv: true, call: $marker.args}`);
for (const v of [1, 2]) {
  const action = `export default () => ${v}; export const args = ({args}) => ["wrapper", ${v}, ...args];`;
  const command = "console.log(JSON.stringify([" + v + ", ...process.argv.slice(2)]))";
  await writeFile(join(test.path, v + "-action.mjs"), action);
  await writeFile(join(test.path, v + "-cli.mjs"), command);
  await writeFile(join(test.path, "versions.yaml"), JSON.stringify({
    name: "stamp", version: v + ".0.0", description: "接口与命令共同选版",
    exports: { actions: { mark: { module: "mark.mjs", schema: { const: "v" + v } }, args: "mark.mjs#args" }, cli: { stamp: "cli.mjs" } },
    artifacts: { default: {
      "mark.mjs": { url: v + "-action.mjs", sha256: hash("sha256", action) },
      "cli.mjs": { url: v + "-cli.mjs", sha256: hash("sha256", command) },
    } },
  }));
  if (v === 1) await global("update", "--project", ".");
  else await global("install", "../versions.yaml");
}
// 仅下载第二版不改变默认选择，也不向全局环境暴露项目命令。
await assert.rejects(invoke(installed, "jr", test.path, "stamp"), { code: 1, stdout: "", stderr: /找不到公开命令.*stamp/ });
const locked = await readFile(join(app, "jr.lock"), "utf8");
const select = ["--version", "marker@2.0.0"];
assert.deepEqual(JSON.parse(await jr(...select, "stamp", "--version")), ["wrapper", 2, "--version"]);
assert.deepEqual(JSON.parse(await jr("stamp")), ["wrapper", 1]);
const native = (...options: string[]) =>
  global("project", "run", "--project", ".", ...options, "marker", "stamp", "hello", "--version");
assert.deepEqual(JSON.parse(await native("--version", "2.0.0")), [2, "hello", "--version"]);
assert.deepEqual(JSON.parse(await native()), [1, "hello", "--version"]);
assert.partialDeepStrictEqual(JSON.parse(await global("plugin", "info", "mark", "--alias", "marker", "--project", ".", "--version", "2.0.0")), {
  name: "marker.mark", version: "2.0.0", schema: { const: "v2" },
});
assert.partialDeepStrictEqual(JSON.parse(await global("plugin", "info", "--project", ".", "stamp", ...select)), {
  binding: { action: "args", version: "2.0.0" },
});
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), locked);
// 预览不显示版本，用互斥输入让同一请求只在第二版通过预检。
await writeFile(join(app, "pair.yaml"), "tasks: [{id: m, run: {$marker.mark: v2}}, {id: h, run: {$helper.version: x}}]");
await assert.rejects(global("preview", "pair.yaml"), { code: 1, stderr: /marker\.mark.*schema/ });
const preview: unknown = JSON.parse(await global("preview", ...select, "pair.yaml"));
assert(Array.isArray(preview) && preview.length === 2);
assert.partialDeepStrictEqual(preview, [
  { id: "m", action: "marker.mark", input: "v2" }, { id: "h", action: "helper.version", input: "x" },
]);
const expected = [{ id: "m", result: 2 }, { id: "h", result: 1 }];
assert.deepEqual(JSON.parse(await global("run", ...select, "pair.yaml")), expected);
// 作为项目命令执行同一请求时，重新加载清单仍须沿用这次选版。
await appendFile(join(app, "jr.yaml"), "\n    pair: ./pair.yaml\n");
assert.deepEqual(JSON.parse(await jr(...select, "pair")), expected);
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), locked, "临时选版不得改写项目锁");
// 先证明同层依赖和第二版可用，再核对锁定的第一版缺件时不会自动换版。
env.JR_HOME = join(test.path, "fresh-home");
await global("install", "../versions.yaml");
await global("install", "../helper.yaml");
assert.deepEqual(JSON.parse(await global("run", ...select, "pair.yaml")), expected);
for (const command of ["preview", "run"]) {
  await assert.rejects(global(command, "marker.mark", "v1"),
    { code: 1, stdout: "", stderr: /stamp@1\.0\.0.*versions\.yaml.*global-jr install --project/ });
}
await global("install", "--project", ".");
assert.deepEqual(JSON.parse(await global("run", "marker.mark", "v1")), [{ id: "default", result: 1 }]);
console.log("命令、预览与动作按别名临时选版，同层依赖不变，锁版缺件拒绝换版并按锁恢复");
