// node workflows/environment.ts：在临时目录安装 JR，核对源码和独立制品的环境选择。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr environments-"));
const root = resolve(import.meta.dirname, "..");
const src = join(root, "src/cli.ts");
const dist = join(lab.path, "dist");
const feed = join(lab.path, "feed");
const app = join(lab.path, "app");
const sub = join(app, "sub");
const home = join(lab.path, "home");
await mkdir(sub, { recursive: true });

function run(entry: string, as: string | undefined, cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: as, JR_HOME: home,
      HOME: lab.path, USERPROFILE: lab.path, TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path,
    },
  }).trim();
}

run(src, "jr", root, "build", dist);
run(src, "global-jr", root, "publish", dist, feed);
const release = join(feed, "jr.yaml");
const [file] = JSON.parse(run(src, "jr", lab.path, "install", release)).projects;
const { cli } = JSON.parse(await readFile(file, "utf8")).exports;
assert.equal(cli.jr.module, "just-run.min.mjs");
assert.equal(cli["global-jr"].module, "global-jr.min.mjs");
const installed = join(dirname(file), cli.jr.module);
const globalEntry = join(dirname(file), cli["global-jr"].module);
const jr = run.bind(null, installed, undefined);
const global = run.bind(null, globalEntry, undefined);
const sourceGlobal = run.bind(null, src, "global-jr");

// 同一个发行项目的两个公开入口也按名称独立管理。
const manage = (...args: string[]) => global(app, ...args);
const bin = (name: string) => join(home, "bin", name + (process.platform === "win32" ? ".cmd" : ""));
manage("use", release);
manage("link", "jr");
assert(existsSync(bin("jr")) && !existsSync(bin("global-jr")));
manage("link", "global-jr");
assert(existsSync(bin("jr")) && existsSync(bin("global-jr")));
manage("unlink", "jr");
assert(!existsSync(bin("jr")) && existsSync(bin("global-jr")));
manage("unlink", "global-jr");
assert(!existsSync(bin("jr")) && !existsSync(bin("global-jr")));
manage("remove", "just-run");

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
manage("install", "--project", ".");
// 查询源和查看本地项目是两种范围，传入二者时不能静默忽略项目。
assert.throws(() => manage("plugin", "list", "--project", ".", "--source", "local"),
  { status: 2, stderr: /互斥/ });
const lock = await readFile(join(app, "jr.lock"), "utf8");
assert.equal(JSON.parse(lock).plugins.tool.version, "1.0.0");
assert.equal(jr(sub, "tool.sample"), "enabled");
assert.throws(() => jr(sub, "build"), { status: 1, stderr: /找不到公开命令.*build/ });
assert.throws(() => global(sub, "install", "--project", "."), { status: 1, stderr: /--project.*jr\.yaml/ });
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), lock);
manage("use", "../sample.yaml");
assert.equal(manage("hello", "say"), "from source");
const names = JSON.parse(manage("plugin", "list")).map((item: { name: string }) => item.name);
assert.deepEqual(names.sort(), ["hello", "sample"]);
assert.equal(jr(lab.path, "sample"), "enabled");
assert.throws(() => jr(app, "sample"), { status: 1, stderr: /找不到公开命令.*sample/ });
manage("update", "sample");
const launcher = bin("sample");
for (const entry of [sourceGlobal, global]) {
  if (entry === global) entry(app, "use", "../sample.yaml");
  entry(app, "link", "sample");
  assert(existsSync(launcher));
  entry(home, "remove", "sample", "--project", ".");
  assert(!existsSync(launcher), "显式指定全局目录后仍残留启动器：" + launcher);
}
assert.throws(() => manage("sample"), { status: 1, stderr: /找不到公开命令.*sample/ });
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), lock);
console.log("临时安装、独立链接、跨目录恢复、全局启用与移除链接通过");

await writeFile(join(home, "jr.yaml"), JSON.stringify({
  plugins: { dev: "./author/jr.yaml", pkg: join(root, "plugins/just-run/project/jr.yaml") },
  exports: { cli: { greeting: "dev#cli/hello", plugin: "pkg#cli/plugin" } },
}));
for (const entry of [sourceGlobal, global]) {
  assert.equal(entry(app, "greeting", "say"), "from source");
  assert.throws(() => entry(app, "hello", "say"), { status: 1, stderr: /找不到公开命令.*hello/ });
  const list = JSON.parse(entry(app, "plugin", "list"));
  assert.deepEqual(list.map((item: { name: string }) => item.name).sort(), ["greeting", "plugin"]);
  assert.equal(JSON.parse(entry(app, "plugin", "info", "greeting")).name, "greeting");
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
for (const [nearest, forced] of [[sourceJr, sourceGlobal], [jr, global]]) {
  assert.equal(nearest(sub, "who"), "local");
  assert.equal(forced(sub, "who"), "global");
  assert.equal(nearest(lab.path, "who"), "global");
  assert.throws(() => nearest(sub, "global"), { status: 2, stderr: /global/ });
  assert.throws(() => forced(sub, "local"), { status: 2, stderr: /local/ });
}
assert.equal(run(src, undefined, sub, "who"), "local");
assert.throws(() => run(src, "undeclared-entry", sub, "who"),
  { status: 1, stdout: "", stderr: /jr\.yaml.*undeclared-entry/ });

// 分开改变文件名和环境变量，避免二者的优先级掩盖错误。
const renamedJr = join(lab.path, "global-jr.mjs");
const renamedGlobal = join(lab.path, "just-run.min.mjs");
await copyFile(installed, renamedJr);
await copyFile(globalEntry, renamedGlobal);
assert.equal(run(renamedJr, undefined, sub, "who"), "local");
assert.equal(run(renamedGlobal, undefined, sub, "who"), "global");
assert.equal(run(installed, "global-jr", sub, "who"), "local");
assert.equal(run(globalEntry, "jr", sub, "who"), "global");
console.log("源码选入口、独立制品改名与反向环境变量、最近项目和强制全局双向无回退通过");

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
