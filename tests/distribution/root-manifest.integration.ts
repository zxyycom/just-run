// node tests/distribution/root-manifest.integration.ts：在临时副本中改动来源项目，核对源码和同一制品的两个入口。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { object } from "../../plugins/contracts/model.ts";
import { relativeWithin } from "../../plugins/paths/index.ts";
import { helpExamples } from "../support/help.ts";
import { sourceLauncher } from "../support/launcher.ts";

const root = resolve(import.meta.dirname, "../..");
await using lab = await mkdtempDisposable(join(tmpdir(), "jr manifest-"));
const project = join(lab.path, "source");
const app = join(lab.path, "consumer");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: join(lab.path, "home"),
  HOME: lab.path, USERPROFILE: lab.path, TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path,
};
await mkdir(project);
await mkdir(app);
for (const path of [
  "package.json", "tsconfig.json", "requests", "plugins", "scripts", "vendor/scheduler-core/src",
  "README.md", "skills/just-run", "docs", "examples",
]) {
  await cp(join(root, path), join(project, path), {
    recursive: true, filter: source => source !== join(root, "plugins/extensions")
      && !["target", "node_modules", ".local", "dist", "__pycache__"].includes(basename(source)),
  });
}
// 提供方重排实现，只更新包导出。根清单和资源脚本若绕开声明，旧路径已不可用。
for (const [plugin, keys] of Object.entries({
  build: ["./standalone"], launcher: ["."], delivery: ["./install", "./start"],
})) {
  const dir = join(project, "plugins", plugin);
  const file = join(dir, "package.json");
  const pkg: unknown = JSON.parse(await readFile(file, "utf8"));
  assert(object(pkg) && object(pkg.exports));
  for (const key of keys) {
    const entry = pkg.exports[key];
    assert(typeof entry === "string", file + " 缺少导出 " + key);
    const from = resolve(dir, entry);
    assert(relativeWithin(dir, from), "只能移动副本内的插件入口");
    const moved = "./moved-" + basename(entry);
    await rename(from, resolve(dir, moved));
    pkg.exports[key] = moved;
  }
  await writeFile(file, JSON.stringify(pkg));
}
// CLI 内部仍可使用原模块。随版动作要按 JR 声明交付另一个实现。
const cli = join(project, "plugins/cli");
await writeFile(join(cli, "jr.yaml"), "exports: {actions: {command: ./flags.mjs#parse}}");
await writeFile(join(cli, "flags.mjs"), "export const parse = flag => ({ flag });");

// 同仓包必须指向可移走的源码副本；仅第三方依赖复用作者的安装结果。
const manifests = [project];
for (const entry of await readdir(join(project, "plugins"), { recursive: true, withFileTypes: true })) {
  if (entry.isFile() && entry.name === "package.json") manifests.push(entry.parentPath);
}
for (const dir of manifests) {
  const manifest: unknown = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  assert(object(manifest));
  const links = {
    ...(object(manifest.devDependencies) ? manifest.devDependencies : {}),
    ...(object(manifest.dependencies) ? manifest.dependencies : {}),
    ...(object(manifest.optionalDependencies) ? manifest.optionalDependencies : {}),
  };
  for (const [id, ref] of Object.entries(links)) {
    if (typeof ref !== "string") continue;
    const source = ref.startsWith("link:") ? resolve(dir, ref.slice(5))
      : join(root, relative(project, dir), "node_modules", id);
    const link = join(dir, "node_modules", id);
    await mkdir(dirname(link), { recursive: true });
    await symlink(source, link, "junction");
  }
}

function command(entry: string, name?: string, home = env.JR_HOME) {
  return (cwd: string, ...args: string[]) => execFileSync(process.execPath, [entry, ...args], {
    cwd, env: { ...env, JR_HOME: home, JR_INVOKED_AS: name },
    encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  }).trim();
}

// 换一个默认启动器，确保跨环境查询的示例不依赖固定的工具名。
const manager: unknown = parse(await readFile(join(root, "jr.yaml"), "utf8"));
assert(object(manager) && object(manager.exports) && object(manager.exports.cli) && object(manager.buildRuntime));
const original = manager.defaultCli;
assert(typeof original === "string");
for (const mapping of [manager.exports.cli, manager.buildRuntime]) {
  assert(Object.hasOwn(mapping, original) && !Object.hasOwn(mapping, "notebook"));
  mapping.notebook = mapping[original];
  delete mapping[original];
}
manager.defaultCli = "notebook";
await writeFile(join(project, "jr.yaml"), stringify(manager));
assert(object(manager.plugins) && typeof manager.plugins.local === "string");
const manifest = resolve(project, manager.plugins.local);
assert(relativeWithin(project, manifest), "只能修改临时副本里的本地执行清单");
const local = dirname(manifest);
const doc: unknown = parse(await readFile(manifest, "utf8"));
assert(object(doc) && object(doc.exports) && object(doc.exports.cli));
const commands = doc.exports.cli;
const execute = "run <target> [input]";
const preview = "preview <target> [input]";
assert(commands[execute] && commands[preview]);
commands["execute <target> [input]"] = commands[execute];
commands[execute] = structuredClone(commands[preview]);
// 换掉公开选项名，仍把配置路径交给原动作的 config 字段。
assert(object(doc.defs) && object(doc.defs.local));
const localOptions = doc.defs.local.options;
assert(object(localOptions) && object(localOptions.config));
localOptions.settings = { ...localOptions.config, field: "config" };
delete localOptions.config;
doc.defs.local.exclusive = ["settings", "version"];
await writeFile(manifest, stringify(doc));
// 用命令树而非可原样复制的脚本，让源码、单文件和随版构建动作都必须提供运行时。
await writeFile(join(app, "jr.yaml"), "exports: {cli: {run: {call: ./echo.mjs, argv: true, example: '{cli} hello'}}}");
await writeFile(join(app, "echo.mjs"), "export default input => input;");
await writeFile(join(app, "config.yaml"), "plugins: {configured: ./echo.mjs}");
const src = join(project, relative(root, sourceLauncher));
const out = join(lab.path, "dist");
const globalSource = command(src, "global-jr");
const skill = await readFile(join(project, "skills/just-run/SKILL.md"), "utf8");
// 在同一个消费项目里，根脚本固定构建 JR，global-jr build 则构建当前项目。
const build = command(join(project, "scripts/build.ts"));
assert.partialDeepStrictEqual(JSON.parse(build(app, out)), { path: out, directory: out });
// 即使改成全局入口的名字，未指定 JR_INVOKED_AS 时仍用清单的 defaultCli。
const renamed = join(lab.path, "global-jr.mjs");
await rename(join(out, "just-run.min.mjs"), renamed);
const pkg: unknown = JSON.parse(await readFile(join(project, "package.json"), "utf8"));
assert(object(pkg) && object(pkg.engines) && typeof pkg.engines.node === "string");
const { engines } = pkg;
const customHome = join(lab.path, "custom");
// 自定义全局命令只接管全局环境，最近项目仍有自己的同名命令。
await mkdir(customHome, { recursive: true });
await writeFile(join(customHome, "jr.yaml"), "exports: {cli: {run: ./global.mjs}}");
await writeFile(join(customHome, "global.mjs"), 'console.log("global command");');
for (const file of [src, renamed]) {
  const nearest = command(file);
  const global = command(file, "global-jr");
  const environment: unknown = JSON.parse(global(app, "check"));
  assert(object(environment));
  assert.equal(environment.readme, file === src ? join(project, "README.md") : undefined);
  assert.partialDeepStrictEqual(environment, {
    ok: true, node: process.versions.node, required: engines.node, entry: file,
  });
  assert.equal(command(file, "global-jr", customHome)(app, "run"), "global command");
  assert.deepEqual(JSON.parse(command(file, undefined, customHome)(app, "run", "hello")), { args: ["hello"] });
  assert.throws(() => nearest(app, "check"), { status: 1, stdout: "", stderr: /check/ });
  const output = join(lab.path, file === src ? "from-source" : "from-artifact");
  global(app, "build", output);
  assert.deepEqual(JSON.parse(command(join(output, "run.mjs"))(lab.path, "hello")), { args: ["hello"] });
  assert.equal(global(app, "skill"), skill.trim());
  assert.match(global(app, "--help"), /Just Run/);
  // 管理动作沿用启动时选择的全局环境，显式指定目录才查询当前项目。
  assert.deepEqual(JSON.parse(global(app, "show")), []);
  const entries: unknown = JSON.parse(global(app, "show", "--in", "."));
  assert(Array.isArray(entries) && entries.length === 1);
  assert.partialDeepStrictEqual(entries[0], { name: "run", kind: "cli" });
  const info: unknown = JSON.parse(global(app, "show", "run", "--in", "."));
  assert.partialDeepStrictEqual(info, { example: "notebook run hello" });
  assert.doesNotMatch(global(app, "inspect", "--help"), /--source/);
  assert.throws(() => global(app, "inspect", "--source", "local"), { status: 2, stderr: /--source/ });
  const preview: unknown = JSON.parse(global(app, "run", "--settings", "config.yaml", "configured", "--help"));
  assert(Array.isArray(preview) && preview.length === 1 && object(preview[0]));
  assert.partialDeepStrictEqual(preview[0], { action: "configured", input: "--help" });
  assert(!("result" in preview[0]));
  // 只核对由声明生成的用法、选项和示例；正文可以引用其他命令。
  for (const name of ["run", "preview"]) {
    const help = global(app, name, "--help");
    assert(help.startsWith("用法：global-jr " + name + " "));
    assert.match(help, /--settings/);
    assert.deepEqual(helpExamples(help), [{ config: "local.yaml", target: "request.json" }]);
    assert.deepEqual(helpExamples(global(app, name, "--help=cli")), ["global-jr " + name + " --settings local.yaml request.json"]);
  }
  assert.throws(() => global(app, "service", "health", "extra"), { status: 2, stderr: /service health/ });
  assert.throws(() => global(app, "setup", "--profile", join(app, "profile"), "--apply", "--remove"),
    { status: 2, stderr: /互斥/ });
}

// 验证失败路径无需安装旧版 Node。改动只在临时源码副本内，独立文件沿用构建时的要求。
for (const [node, stderr] of [["<1", /<1/], ["  ", /options\.node/]] as const) {
  await writeFile(join(project, "package.json"), JSON.stringify({ ...pkg, engines: { node } }));
  assert.throws(() => globalSource(app, "check"), { status: 1, stdout: "", stderr });
}
assert.partialDeepStrictEqual(JSON.parse(command(renamed, "global-jr")(app, "check")), { ok: true, required: engines.node });

// 静态检查不加载业务代码。
assert(object(doc.exports.actions));
doc.exports.actions.preview = "./trap.mjs";
await writeFile(join(local, "trap.mjs"), 'throw new Error("检查清单不应初始化 local");');
await writeFile(manifest, stringify(doc));
const expanded: unknown = JSON.parse(globalSource(local, "inspect", manifest));
assert(object(expanded) && !("defs" in expanded));
assert.partialDeepStrictEqual(expanded, {
  exports: { cli: { [execute]: { call: "$preview" }, [preview]: { call: "$preview" } } },
});
// 随版工具必须能从搬移后的发行目录加载，不再借用构建时的 JR 源码树。
await rename(project, join(lab.path, "offline-source"));
const moved = join(lab.path, "moved");
await rename(out, moved);
assert.match(command(join(moved, "install.mjs"))(app, "--help"), /--from/);
assert.throws(() => command(join(moved, "app-start.mjs"))(app, "unknown"), { status: 1, stderr: /start\.mjs.*settings/ });
const tools = join(lab.path, "tools");
await mkdir(tools);
await writeFile(join(tools, "jr.yaml"), stringify({ plugins: {
  make: join(moved, "plugins/build/jr.yaml"), manage: join(moved, "plugins/just-run/project/jr.yaml"),
  flags: join(moved, "plugins/cli/jr.yaml"),
} }));
const global = command(renamed, "global-jr");
assert.partialDeepStrictEqual(JSON.parse(global(tools, "execute", "flags.command", "--help")), [{ result: { flag: "--help" } }]);
await writeFile(join(tools, "make.json"), JSON.stringify({ run: { "$make.build": { directory: app, out: join(app, "dist") } } }));
assert.partialDeepStrictEqual(JSON.parse(global(tools, "execute", "make.json")), [{ result: { path: join(app, "dist") } }]);
assert.deepEqual(JSON.parse(command(join(app, "dist/run.mjs"))(tools, "hello")), { args: ["hello"] });
await writeFile(join(tools, "inspect.json"), JSON.stringify({ run: { "$manage.inspect": { in: app } } }));
assert.partialDeepStrictEqual(JSON.parse(global(tools, "execute", "inspect.json")),
  [{ result: { exports: { cli: { run: { call: "./echo.mjs" } } } } }]);
console.log("重排插件入口后，根脚本自举、源码与制品的环境选择和构建、移走源码后的随版工具通过");
