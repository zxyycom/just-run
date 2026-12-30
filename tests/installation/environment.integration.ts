// node tests/installation/environment.integration.ts：在临时目录安装 JR，核对源码和独立制品的环境选择。
import { sourceLauncher as src } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { object } from "../../plugins/contracts/model.ts";
import { helpExamples } from "../support/help.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr environments-"));
const root = resolve(import.meta.dirname, "../..");
const dist = join(lab.path, "dist");
const feed = join(lab.path, "feed");
const app = join(lab.path, "app");
const sub = join(app, "sub");
const home = join(lab.path, "home");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: home,
  HOME: lab.path, USERPROFILE: lab.path, TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path,
  APPDATA: join(lab.path, "roaming"), LOCALAPPDATA: join(lab.path, "local"),
  PNPM_HOME: join(lab.path, "pnpm"), PNPM_CONFIG_STORE_DIR: join(lab.path, "store"), PNPM_CONFIG_OFFLINE: "true",
};
await mkdir(sub, { recursive: true });

function run(entry: string, as: string | undefined, cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
    env: { ...env, JR_INVOKED_AS: as },
  }).trim();
}

run(src, "jr", root, "build", dist);
run(src, "global-jr", root, "publish", dist, feed);
const release = join(feed, "jr.yaml");
const install: unknown = JSON.parse(run(src, "jr", lab.path, "install", release));
assert(object(install) && Array.isArray(install.manifests));
const [file] = install.manifests;
assert(typeof file === "string");
const entry = { module: "just-run.min.mjs" };
assert.partialDeepStrictEqual(JSON.parse(await readFile(file, "utf8")), {
  exports: { cli: { jr: entry, "global-jr": entry } },
});
const installed = join(dirname(file), entry.module);
const jr = run.bind(null, installed, "jr");
const global = run.bind(null, installed, "global-jr");
// 接入时使用目录联接，之后从真实目录执行，也必须加载同一个提供方。
const member = join(lab.path, "other/member");
const alias = join(lab.path, "alias");
await mkdir(member, { recursive: true });
await symlink(member, alias, process.platform === "win32" ? "junction" : "dir");
await writeFile(join(member, "jr.yaml"), "plugins: {}");
for (const name of ["right", "other/right"]) {
  const dir = join(lab.path, name);
  await mkdir(dir);
  await writeFile(join(dir, "jr.yaml"), "exports: {cli: {who: ./which.mjs}}");
  await writeFile(join(dir, "which.mjs"), "console.log(" + JSON.stringify(name) + ")");
}
global(app, "add", "../right", "--in", "../alias");
assert.equal(global(member, "exec", "--in", ".", "--from", "right", "--", "who"), "right");

// 普通 Node 库不产生 JR 入口，仍然能从同一个显式目录移除。
const bare = join(lab.path, "bare");
const plain = join(lab.path, "plain");
await mkdir(bare);
await mkdir(plain);
await writeFile(join(bare, "package.json"), '{"private":true}');
await writeFile(join(plain, "package.json"), '{"name":"plain","version":"1.0.0"}');
global(app, "add", "../plain", "--in", "../bare");
assert(existsSync(join(bare, "node_modules/plain/package.json")));
assert(!existsSync(join(bare, "jr.yaml")), "普通库不能把 Node 项目变成 JR 项目");
global(app, "remove", "plain", "--in", "../bare");
assert(!existsSync(join(bare, "node_modules/plain/package.json")));
const remaining: unknown = JSON.parse(await readFile(join(bare, "package.json"), "utf8"));
assert(object(remaining) && remaining.private === true);
assert(remaining.dependencies === undefined || (object(remaining.dependencies) && !("plain" in remaining.dependencies)));
const sourceGlobal = run.bind(null, src, "global-jr");
const manage = (...args: string[]) => global(app, ...args);
const windows = process.platform === "win32";
const bin = (name: string) => join(home, "bin", name + (windows ? ".cmd" : ""));

// 共用制品应选中原导出，帮助仍显示用户能直接调用的全名。
const consumer = join(lab.path, "consumer");
await mkdir(consumer);
await writeFile(join(consumer, "jr.yaml"), "plugins: {tools: ../feed/jr.yaml}");
global(consumer, "install", "--in", ".");
const tools = (...args: string[]) => global(consumer, "exec", "--in", ".", "--from", "tools", "--", "global-jr", ...args);
const examples = helpExamples(tools("--help"));
const rendered = helpExamples(tools("--help=cli"));
const inspect = rendered.indexOf("global-jr exec --in . --from tools -- global-jr inspect");
assert(inspect >= 0, "缺少已安装别名下的 inspect 示例");
assert.deepEqual(examples[inspect], { args: ["inspect"] });
assert.deepEqual(JSON.parse(tools("show")), []);

const script = 'console.log("enabled")';
await writeFile(join(lab.path, "sample.mjs"), script);
await writeFile(join(lab.path, "sample.yaml"), JSON.stringify({
  name: "sample", version: "1.0.0", exports: { cli: { sample: "sample.mjs" } },
  artifacts: { default: { "sample.mjs": { url: "sample.mjs", sha256: hash("sha256", script) } } },
}));
await writeFile(join(app, "jr.yaml"), "plugins: {tool: ../sample.yaml}");
await mkdir(join(home, "author"), { recursive: true });
await writeFile(join(home, "author/jr.yaml"), "exports: {cli: {hello: {commands: {say: ./hello.mjs}}}}");
await writeFile(join(home, "author/hello.mjs"), 'export default () => "from source";');
await writeFile(join(home, "jr.yaml"), "plugins: {dev: ./author/jr.yaml}");
assert.equal(sourceGlobal(app, "hello", "say"), "from source");
manage("install", "--in", ".");
// 查询源和查看本地项目是两种范围，传入二者时不能静默忽略项目。
assert.throws(() => manage("show", "--in", ".", "--source", "local"),
  { status: 2, stderr: /互斥/ });
const lock = await readFile(join(app, "jr.lock"), "utf8");
assert.partialDeepStrictEqual(JSON.parse(lock), { plugins: { tool: { version: "1.0.0" } } });
assert.equal(global(sub, "exec", "--in", "..", "--from", "tool", "--", "sample"), "enabled");
assert.throws(() => jr(sub, "tool.sample"), { status: 1, stdout: "", stderr: /找不到公开命令.*tool\.sample/ });
assert.throws(() => jr(sub, "build"), { status: 1, stderr: /找不到公开命令.*build/ });
assert.throws(() => global(sub, "install", "--in", "."), { status: 1, stderr: /--in.*jr\.yaml/ });
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), lock);
manage("use", "../sample.yaml");
assert.equal(manage("hello", "say"), "from source");
function names(output: string) {
  const rows: unknown = JSON.parse(output);
  assert(Array.isArray(rows) && rows.every(object));
  return rows.map(item => item.name).sort();
}
for (const entry of [sourceGlobal, global]) {
  assert.deepEqual(names(entry(app, "show")), ["hello", "sample"]);
  assert.deepEqual(names(entry(app, "show", "--in", ".")), []);
  assert.partialDeepStrictEqual(JSON.parse(entry(app, "show", "sample", "--from", "tool", "--in", ".")),
    { alias: "tool", kind: "cli", name: "sample", version: "1.0.0", invocation: "jr sample" });
}
assert.equal(jr(lab.path, "sample"), "enabled");
assert.throws(() => jr(app, "sample"), { status: 1, stderr: /找不到公开命令.*sample/ });
manage("update", "sample");
const launcher = bin("sample");
for (const entry of [sourceGlobal, global]) {
  if (entry === global) entry(app, "use", "../sample.yaml");
  entry(app, "link", "sample");
  assert(existsSync(launcher));
  assert.throws(() => entry(home, "remove", "sample", "--in", "."),
    { status: 1, stderr: /--in.*全局环境/ });
  assert(existsSync(launcher), "误目标被拒绝后必须保留链接：" + launcher);
  entry(home, "remove", "sample");
  assert(!existsSync(launcher), "全局移除后仍残留启动器：" + launcher);
}
assert.throws(() => manage("sample"), { status: 1, stderr: /找不到公开命令.*sample/ });
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), lock);
console.log("临时安装、跨目录恢复、全局管理与显式项目查询通过");

// 两个启动器须覆盖继承的入口名；撤销 jr 后仍可经 global-jr 调用全局命令。
function linked(name: "jr" | "global-jr" | "hello", ...args: string[]) {
  const entry = relative(sub, bin(name));
  return execFileSync(windows ? process.env.ComSpec! : entry, windows ? ["/d", "/c", entry, ...args] : args, {
    cwd: sub, env: { ...env, JR_INVOKED_AS: "undeclared-entry" },
    encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  }).trim();
}
manage("use", release);
manage("link", "jr");
assert(!existsSync(bin("global-jr")));
manage("link", "global-jr");
// 让共用单文件从项目外的普通入口建链，再到没有 exec 的项目内执行。
jr(lab.path, "link", "hello");
await writeFile(join(app, "jr.yaml"), "plugins: {tool: ../sample.yaml}\nexports: {cli: {here: ./here.mjs}}\n");
await writeFile(join(app, "here.mjs"), "console.log('local')");
assert.equal(linked("jr", "here"), "local");
assert.equal(linked("hello", "say"), "from source");
manage("unlink", "hello");
assert.equal(linked("global-jr", "exec", "--in", "..", "--from", "tool", "--", "sample"), "enabled");
manage("unlink", "jr");
assert(!existsSync(bin("jr")));
assert.equal(linked("global-jr", "hello", "say"), "from source");
manage("unlink", "global-jr");
assert(!existsSync(bin("global-jr")));
manage("remove", "just-run");
console.log("同一制品的 jr 和 global-jr 分别链接、选择环境和撤销通过");

// 根树的 remove 管理依赖；显式指定依赖后只执行它公开的 remove，保留目标参数。
await mkdir(join(home, "tools"));
await writeFile(join(home, "tools/jr.yaml"), JSON.stringify({
  name: "maintenance", commands: { private: "./private.yaml" },
  exports: { cli: { remove: { call: "./remove.mjs", argv: true, example: "{cli} file" } } },
}));
await writeFile(join(home, "tools/remove.mjs"), "export default ({args}) => args;");
await writeFile(join(home, "jr.yaml"), "plugins: {dev: ./tools/jr.yaml}");
const manifest = await readFile(join(home, "jr.yaml"), "utf8");
for (const entry of [sourceGlobal, global]) {
  const runTool = (from: string, ...args: string[]) => entry(app, "exec", "--from", from, "--", ...args);
  assert.match(entry(app, "remove", "--help"), /移除依赖/);
  assert.doesNotMatch(entry(app, "exec", "--help"), /--source/);
  assert.deepEqual(helpExamples(runTool("dev", "remove", "--help")), ["global-jr exec --from dev -- remove file"]);
  assert.throws(() => entry(app, "exec", "--source", "local", "--from", "dev", "--", "remove"), { status: 2, stderr: /--source/ });
  const args = ["dev", "--help", "--", "-1"];
  assert.deepEqual(JSON.parse(runTool("dev", "remove", ...args)), args);
  assert.deepEqual(JSON.parse(runTool("dev", "remove")), []);
  assert.throws(() => runTool("tool", "sample"), { status: 1, stdout: "", stderr: /找不到项目依赖.*tool/ });
  assert.throws(() => runTool("dev", "private"), { status: 1, stdout: "", stderr: /找不到公开命令.*private/ });
  assert.throws(() => runTool("dev", "install"), { status: 1, stdout: "", stderr: /找不到公开命令.*install/ });
}
assert.equal(await readFile(join(home, "jr.yaml"), "utf8"), manifest);
console.log("指定依赖执行重名命令、参数透传和拒绝回退通过");

await writeFile(join(home, "jr.yaml"), JSON.stringify({
  plugins: { dev: "./author/jr.yaml", pkg: join(root, "plugins/manager/jr.yaml") },
  exports: { cli: { greeting: "dev#cli/hello", show: "pkg#cli/show" } },
}));
for (const entry of [sourceGlobal, global]) {
  assert.equal(entry(app, "greeting", "say"), "from source");
  assert.throws(() => entry(app, "hello", "say"), { status: 1, stderr: /找不到公开命令.*hello/ });
  assert.deepEqual(names(entry(app, "show")), ["greeting", "show"]);
  assert.partialDeepStrictEqual(JSON.parse(entry(app, "show", "greeting")), { name: "greeting" });
}
console.log("自定义全局清单按挂载名执行和查询，未挂载的命令不可见");

for (const [dir, name] of [[home, "global"], [app, "local"]]) {
  await writeFile(join(dir, "jr.yaml"), JSON.stringify({
    defaultCli: "tools",
    exports: { cli: {
      jr: { commands: { other: "./who.mjs" } },
      tools: { commands: { who: "./who.mjs", [name]: "./who.mjs" } },
    } },
  }));
  await writeFile(join(dir, "who.mjs"), "export default () => " + JSON.stringify(name));
}
const sourceJr = run.bind(null, src, "jr");
for (const [entry, nearest, forced] of [[src, sourceJr, sourceGlobal], [installed, jr, global]] as const) {
  assert.equal(run(entry, undefined, sub, "who"), "local");
  assert.equal(nearest(sub, "who"), "local");
  assert.equal(forced(sub, "who"), "global");
  assert.match(nearest(sub, "who", "--help"), /^用法：jr who /);
  assert.match(forced(sub, "who", "--help"), /^用法：global-jr who /);
  assert.throws(() => run(entry, "undeclared-entry", sub, "who"),
    { status: 1, stdout: "", stderr: /undeclared-entry/ });
  assert.equal(nearest(lab.path, "who"), "global");
  assert.throws(() => nearest(sub, "global"), { status: 2, stderr: /global/ });
  assert.throws(() => forced(sub, "local"), { status: 2, stderr: /local/ });
}
// 文件名刻意与全局入口相同，缺省时仍按清单选 jr。
const renamed = join(lab.path, "global-jr.mjs");
await copyFile(installed, renamed);
assert.equal(run(renamed, undefined, sub, "who"), "local");
assert.equal(run(renamed, "global-jr", sub, "who"), "global");
console.log("源码与单文件的默认入口、显式切换、拒绝未知入口、改名及双向无回退通过");

// 未声明默认树时同名 jr 只是公开命令；无效选择也不能退到 jr 或全局的 who。
const commands = { jr: { commands: { who: "./who.mjs" } }, script: "./who.mjs" };
const project = (defaultCli?: string) =>
  writeFile(join(app, "jr.yaml"), JSON.stringify({ defaultCli, exports: { cli: commands } }));
await project();
for (const nearest of [sourceJr, jr]) {
  assert.equal(nearest(sub, "jr", "who"), "local");
  assert.throws(() => nearest(sub, "who"), { status: 1, stdout: "", stderr: /找不到公开命令.*who/ });
}
for (const invalid of ["missing", "script"]) {
  await project(invalid);
  assert.throws(() => jr(sub, "who"),
    { status: 1, stdout: "", stderr: new RegExp("defaultCli.*" + invalid + ".*命令树") });
}
console.log("未指定 defaultCli 时 jr 为普通命令，缺失或非命令树的默认入口拒绝执行");
