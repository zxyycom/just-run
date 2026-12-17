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

function run(entry: string, as: string, cwd: string, ...args: string[]) {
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
const installed = join(dirname(file), JSON.parse(await readFile(file, "utf8")).exports.cli.jr.module);
const globalEntry = join(lab.path, "global-jr.mjs");
await copyFile(installed, globalEntry);

// 成对提供的入口应一起链接、一起解除，不能留下只能访问当前项目的半套命令。
const manage = (...args: string[]) => run(globalEntry, "", app, ...args);
const bin = (name: string) => join(home, "bin", name + (process.platform === "win32" ? ".cmd" : ""));
manage("use", release);
manage("link", "jr");
assert.throws(() => manage("unlink", "global-jr"), { status: 1, stderr: /成对管理/ });
assert(existsSync(bin("jr")) && existsSync(bin("global-jr")));
manage("unlink", "jr");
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
assert.equal(run(src, "global-jr", app, "hello", "say"), "from source");
run(globalEntry, "", app, "install", "--project", ".");
// 查询源和查看本地项目是两种范围，传入二者时不能静默忽略项目。
assert.throws(() => run(globalEntry, "", app, "plugin", "list", "--project", ".", "--source", "local"),
  { status: 2, stderr: /互斥/ });
const lock = await readFile(join(app, "jr.lock"), "utf8");
assert.equal(JSON.parse(lock).plugins.tool.version, "1.0.0");
assert.equal(run(installed, "", sub, "tool.sample"), "enabled");
assert.throws(() => run(installed, "", sub, "build"), { status: 1, stderr: /找不到公开命令.*build/ });
assert.throws(() => run(globalEntry, "", sub, "install", "--project", "."), { status: 1, stderr: /--project.*jr\.yaml/ });
assert.equal(await readFile(join(app, "jr.lock"), "utf8"), lock);
run(globalEntry, "", app, "use", "../sample.yaml");
assert.equal(run(globalEntry, "", app, "hello", "say"), "from source");
const names = JSON.parse(run(globalEntry, "", app, "plugin", "list")).map((item: { name: string }) => item.name);
assert.deepEqual(names.sort(), ["hello", "sample"]);
assert.equal(run(installed, "", lab.path, "sample"), "enabled");
assert.throws(() => run(installed, "", app, "sample"), { status: 1, stderr: /找不到公开命令.*sample/ });
run(globalEntry, "", app, "update", "sample");
const launcher = bin("sample");
for (const entry of [src, installed]) {
  if (entry === installed) run(entry, "global-jr", app, "use", "../sample.yaml");
  run(entry, "global-jr", app, "link", "sample");
  assert(existsSync(launcher));
  run(entry, "global-jr", home, "remove", "sample", "--project", ".");
  assert(!existsSync(launcher), "显式指定全局目录后仍残留启动器：" + launcher);
}
assert.throws(() => run(globalEntry, "", app, "sample"), { status: 1, stderr: /找不到公开命令.*sample/ });
console.log("临时安装、按文件名分派、跨目录恢复、全局启用与移除链接通过");

await writeFile(join(home, "jr.yaml"), JSON.stringify({
  plugins: { dev: "./author/jr.yaml", pkg: join(root, "plugins/just-run/project/jr.yaml") },
  exports: { cli: { greeting: "dev#cli/hello", plugin: "pkg#cli/plugin" } },
}));
for (const entry of [src, installed]) {
  const global = (...args: string[]) => run(entry, "global-jr", app, ...args);
  assert.equal(global("greeting", "say"), "from source");
  assert.throws(() => global("hello", "say"), { status: 1, stderr: /找不到公开命令.*hello/ });
  const list = JSON.parse(global("plugin", "list"));
  assert.deepEqual(list.map((item: { name: string }) => item.name).sort(), ["greeting", "plugin"]);
  assert.equal(JSON.parse(global("plugin", "info", "greeting")).name, "greeting");
}
console.log("自定义全局清单按挂载名执行和查询，未挂载的命令不可见");

for (const [dir, name] of [[home, "global"], [app, "local"]]) {
  await writeFile(join(dir, "jr.yaml"), JSON.stringify({
    exports: { cli: { jr: { commands: { who: "./who.mjs", [name]: "./who.mjs" } } } },
  }));
  await writeFile(join(dir, "who.mjs"), "export default () => " + JSON.stringify(name));
}
for (const entry of [src, installed]) {
  assert.equal(run(entry, "jr", sub, "who"), "local");
  assert.equal(run(entry, "global-jr", sub, "who"), "global");
  assert.equal(run(entry, "jr", lab.path, "who"), "global");
  assert.throws(() => run(entry, "jr", sub, "global"), { status: 2, stderr: /global/ });
  assert.throws(() => run(entry, "global-jr", sub, "local"), { status: 2, stderr: /local/ });
}
console.log("源码与独立制品：最近清单、项目外全局、强制全局和双向无回退通过");
