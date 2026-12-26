// node tests/distribution/build.integration.ts；需要 PATH 中的 Bun，全部产物和本机选择只落在临时目录。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { copyFile, mkdir, mkdtempDisposable, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readDocument } from "../../plugins/dsl/document.ts";
import { release } from "../../plugins/sources/release.ts";
import { isStringArray, object } from "../../plugins/contracts/model.ts";

const root = resolve(import.meta.dirname, "../..");
await using sandbox = await mkdtempDisposable(join(tmpdir(), "jr build-"));
const temp = sandbox.path;
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: join(temp, "home"),
  HOME: temp, USERPROFILE: temp, TEMP: temp, TMP: temp, TMPDIR: temp,
};
function invokedAs(name?: string) {
  return (cwd: string, entry: string, ...args: string[]) => execFileSync(process.execPath, [entry, ...args], {
    cwd, env: name ? { ...env, JR_INVOKED_AS: name } : env,
    encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  });
}
const run = invokedAs();
const globalJr = invokedAs("global-jr");

{
  const first = join(temp, "out-1");
  const second = join(temp, "out-2");
  const alone = join(temp, "alone");
  const notesProject = join(root, "examples/command-tree");
  await mkdir(alone);
  async function verifyBuild(out: string) {
    const file = "just-run.min.mjs";
    const report = await readDocument(join(out, "build.json"));
    assert(object(report) && object(report.files) && object(report.files[file]) && object(report.resources));
    assert.deepEqual(Object.keys(report.files), [file]);
    // 根目录可以增加安装资源；额外生成的独立入口或未登记的脚本会使自举交付不完整。
    for (const name of await readdir(out)) {
      if (name.endsWith(".mjs") && name !== file) assert(Object.hasOwn(report.resources, name), name);
    }
    const readme = join(out, "README.md");
    assert.partialDeepStrictEqual(JSON.parse(globalJr(alone, join(out, file), "check")), { ok: true, readme });
    assert.partialDeepStrictEqual(report.resources, {
      "README.md": { sha256: hash("sha256", await readFile(readme)) },
      "app-start.mjs": { sha256: hash("sha256", await readFile(join(out, "app-start.mjs"))) },
      "install.mjs": { sha256: hash("sha256", await readFile(join(out, "install.mjs"))) },
    });
    assert(object(report.exports) && object(report.exports.cli));
    assert.deepEqual(Object.keys(report.exports.cli).sort(), ["global-jr", "jr"]);
    for (const name of ["jr", "global-jr"]) assert.partialDeepStrictEqual(report.exports.cli[name], { module: file });
    const { inputs } = report.files[file];
    assert(isStringArray(inputs) && inputs.includes("jr.yaml"));
    assert(!inputs.some(path => path.includes(".build-")));
    const cli = out + "-renamed.mjs";
    await copyFile(join(out, file), cli);
    const isolated: unknown = JSON.parse(run(alone, cli, "check"));
    assert(object(isolated) && isolated.ok === true && !("readme" in isolated));
    const skill = run(alone, cli, "skill");
    assert.equal(skill, await readFile(join(root, "skills/just-run/SKILL.md"), "utf8"));
    // Skill 内的随版路径是行内代码，移动源码正文时不会随 Markdown 链接重写。
    const manuals = new Set(Array.from(skill.matchAll(/`((?:docs|packages|plugins)\/[^\s`]+\.md)`/g), match => match[1]));
    assert(manuals.size, "Skill 缺少随版文档入口");
    for (const manual of manuals) {
      assert(Object.hasOwn(report.resources, manual), "随版资源未登记：" + manual);
      assert((await readFile(join(out, manual), "utf8")).trim(), "随版说明为空：" + manual);
    }
    // 用户可单独带走 Node 入口，不应要求 JR 清单、CLI 或作者的 node_modules。
    await copyFile(join(out, "plugins/settings/index.mjs"), join(alone, "settings.mjs"));
    const read = 'import { createSettings } from "./settings.mjs"; ' +
      'console.log(JSON.stringify(await createSettings({ id: "example", fields: { quality: 80 } }).resolve()));';
    assert.deepEqual(JSON.parse(run(alone, "--input-type=module", "-e", read)), {
      values: { quality: 80 }, sources: { quality: "default" },
    });
    assert.equal(run(notesProject, cli, "notes", "count", "hello").trim(), "5");
    const args = ["--config", join(root, "examples/local.yaml"), "count", "hello"];
    const preview: unknown = JSON.parse(globalJr(notesProject, cli, "preview", ...args));
    assert(Array.isArray(preview) && preview.length === 1);
    assert.partialDeepStrictEqual(preview[0], { action: "count", input: "hello" });
    assert.deepEqual(JSON.parse(globalJr(notesProject, cli, "run", ...args)), [{ id: "default", result: 5 }]);
    return cli;
  }
  // 第一轮由 Node 运行根构建脚本，第二轮只用上一轮改名后的全局入口。
  run(temp, join(root, "scripts/build.ts"), first);
  const builder = await verifyBuild(first);
  globalJr(root, builder, "build", second);
  const cli = await verifyBuild(second);
  assert.match(run(alone, cli, "--help"), /Just Run/);

  // JR 自举仍有根项目源码。换用普通笔记项目，验证单文件自带的构建运行时。
  const notes = join(temp, "notes");
  globalJr(notesProject, cli, "build", notes);
  assert.equal(run(alone, join(notes, "notes.mjs"), "count", "hello").trim(), "5");

  // CLI 预设分派一次作者请求；公开构建动作直接处理目标项目，不递归执行这些命令。
  const custom = join(temp, "custom");
  const calls = join(custom, "calls");
  await mkdir(custom);
  await writeFile(join(custom, "jr.yaml"), JSON.stringify({
    commands: { build: "./custom.yaml", pack: "./custom.yaml", bundle: "./custom.yaml" },
    plugins: { record: { module: "./record.mjs", slots: ["/options"], dev: true } },
    exports: { cli: { hello: "./hello.mjs" } },
  }));
  await writeFile(join(custom, "hello.mjs"), 'console.log("hello");');
  await writeFile(join(custom, "custom.yaml"), "run: {$record: {options: {$input: {}}}}");
  await writeFile(join(custom, "record.mjs"), `import { appendFileSync } from "node:fs";
export default async ({ options }, ctx) => {
  const { args } = await ctx.get(options);
  appendFileSync(new URL("./calls", import.meta.url), args[0] + ";");
  return args;
};`);
  for (const [command, ...args] of [["build", "standalone"], ["pack", "plugin.tgz"],
    ["bundle", "app.mjs", "--jr", first, "--in", custom, "--config", "site.yaml"]]) {
    const cwd = command === "bundle" ? alone : custom;
    assert.deepEqual(JSON.parse(globalJr(cwd, cli, command, ...args)), args);
  }
  const caller = join(temp, "caller");
  await mkdir(caller);
  await writeFile(join(caller, "jr.yaml"), JSON.stringify({ plugins: { make: join(first, "plugins/build/jr.yaml") } }));
  await writeFile(join(caller, "request.json"), JSON.stringify({ run: { "$make.build": { directory: custom, out: join(custom, "dist") } } }));
  globalJr(caller, cli, "run", "request.json");
  assert.equal(run(alone, join(custom, "dist/hello.mjs")).trim(), "hello");
  assert.equal(await readFile(calls, "utf8"), "standalone;plugin.tgz;app.mjs;");

  // 源码目录与构建插件同名的普通工具，不需要提供下一轮构建用的运行时。
  const tool = join(temp, "tool");
  const modules = join(tool, "plugins/build");
  await mkdir(modules, { recursive: true });
  await writeFile(join(tool, "jr.yaml"), "exports: {cli: {tool: {call: ./plugins/build/index.ts}}}");
  await writeFile(join(modules, "composition.ts"), "export const value = 42;");
  await writeFile(join(modules, "index.ts"), 'import { value } from "./composition.ts"; export default () => value;');
  globalJr(tool, cli, "build");
  assert.equal(run(alone, join(tool, "dist/tool.mjs")).trim(), "42");

  // 携带构建运行时不接管启动。只有显式声明的命令才调用指定模块的 start。
  const runtime = fileURLToPath(import.meta.resolve("@just-run/build/standalone"));
  await writeFile(join(tool, "runtime.mjs"), "export * from " + JSON.stringify(runtime) + ";");
  await writeFile(join(modules, "launch.mjs"),
    'export async function start(run, ...args) { console.log(JSON.stringify([(await run([])).stdout.trim(), ...args])); }');
  const command = { call: "./plugins/build/index.ts" };
  const launch = { module: "./runtime.mjs", start: "./plugins/build/launch.mjs" };
  const options = { label: 'a"b', nested: [true, null, { count: 2 }] };
  const toolManifest = {
    buildRuntime: {
      jr: "./runtime.mjs",
      renamed: launch,
      custom: { ...launch, options },
    },
    exports: { cli: { jr: command, renamed: command, custom: command } },
  };
  await writeFile(join(tool, "jr.yaml"), JSON.stringify(toolManifest));
  globalJr(tool, cli, "build");
  assert.equal(run(alone, join(tool, "dist/jr.mjs")).trim(), "42");
  assert.deepEqual(JSON.parse(run(alone, join(tool, "dist/renamed.mjs"))), ["42"]);
  assert.deepEqual(JSON.parse(run(alone, join(tool, "dist/custom.mjs"))), ["42", options]);
  for (const invalid of [{ module: launch.module, options: {} }, { ...launch, options: [] }, { ...launch, options: null }]) {
    await writeFile(join(tool, "jr.yaml"), JSON.stringify({ ...toolManifest, buildRuntime: { custom: invalid } }));
    assert.throws(() => globalJr(tool, cli, "build"), { status: 1, stderr: /buildRuntime\.custom\.options/ });
  }

  // 作者请求可以改名；直接安装作者目录绕过请求，仍按运行时声明共用一个制品。
  await writeFile(join(tool, "who.mjs"), "export default (_, ctx) => ctx.action;");
  const who = { call: "./who.mjs" };
  const shared = { ...launch, file: "shared.mjs" };
  const builderModule = fileURLToPath(import.meta.resolve("@just-run/build"));
  const pair = {
    name: "pair", version: "1.0.0", description: "同一命令的两种启动方式",
    commands: { build: "./build.yaml" },
    plugins: { pack: { module: builderModule + "#pack", slots: ["/invocation"], dev: true } },
    exports: { cli: { plain: who, fancy: who } },
    defaultCli: "fancy",
    buildRuntime: { plain: shared, fancy: { ...shared, options } },
  };
  await writeFile(join(tool, "jr.yaml"), JSON.stringify(pair));
  await writeFile(join(tool, "build.yaml"), JSON.stringify({
    run: { $pack: { invocation: { $input: {} }, cli: { plain: "both.mjs", fancy: "both.mjs" } } },
  }));
  const packed = join(temp, "packed");
  globalJr(tool, cli, "build", packed);
  assert.deepEqual((await readdir(packed)).sort(), ["both.mjs", "build.json"]);
  const both = join(packed, "both.mjs");
  assert.deepEqual(JSON.parse(run(alone, both)), ["fancy", options]);
  assert.deepEqual(JSON.parse(invokedAs("plain")(alone, both)), ["plain"]);
  assert.throws(() => invokedAs("unknown")(alone, both), { status: 1, stderr: /unknown/ });
  globalJr(tool, cli, "use", ".");
  const lock: unknown = JSON.parse(await readFile(join(env.JR_HOME, "jr.lock"), "utf8"));
  assert(object(lock) && object(lock.plugins) && object(lock.plugins.pair) && object(lock.plugins.pair.artifacts));
  assert.deepEqual(Object.keys(lock.plugins.pair.artifacts), ["shared.mjs"]);
  assert.deepEqual(JSON.parse(globalJr(alone, cli, "plain")), ["plain"]);
  assert.deepEqual(JSON.parse(globalJr(alone, cli, "fancy")), ["fancy", options]);

  // 同样的短键不代表同一个调用目标。命令声明、绑定和运行时各自都能阻止合并。
  for (const [other, runtime] of [
    [{ ...command, description: "不同的命令" }, shared],
    [{ call: "./other.ts" }, shared],
    [command, { ...shared, module: "./other.ts" }],
    [command, { ...shared, start: "./other.ts" }],
  ]) {
    await writeFile(join(tool, "jr.yaml"), JSON.stringify({
      exports: { cli: { plain: command, fancy: other } }, buildRuntime: { plain: shared, fancy: runtime },
    }));
    assert.throws(() => globalJr(tool, cli, "build"), { status: 1, stderr: /shared\.mjs.*制品路径冲突/ });
  }
  await writeFile(join(tool, "jr.yaml"), JSON.stringify({
    ...toolManifest, buildRuntime: { custom: { ...launch, file: "invalid.js" } },
  }));
  assert.throws(() => globalJr(tool, cli, "build"), { status: 1, stderr: /\.mjs 文件名/ });

  await writeFile(join(tool, "jr.yaml"), JSON.stringify(toolManifest));
  await writeFile(join(modules, "launch.mjs"), "export const wrong = 1;");
  assert.throws(() => globalJr(tool, cli, "build"), { status: 1, stderr: /exports\.cli\.renamed.*构建失败/ });
  assert.deepEqual(JSON.parse(run(alone, join(tool, "dist/renamed.mjs"))), ["42"]);

  const author = join(temp, "author");
  await mkdir(author);
  const action = {
    module: "./math.mjs#add", slots: ["/from"], schema: { type: "object" }, resultSchema: { type: "number" },
    callbacks: { "/from": { schema: { type: "string" }, resultSchema: { type: "number" } } },
  };
  const project = {
    name: "math", version: "1.0.0", description: "两数相加",
    exports: { cli: { sum: "./main.mjs" }, actions: { add: action } },
  };
  const file = join(author, "jr.yaml");
  await writeFile(file, JSON.stringify(project));
  await writeFile(join(author, "math.mjs"), "export const add = ({a,b}) => a + b;\n");
  await writeFile(join(author, "main.mjs"), [
    'import { add } from "./math.mjs";',
    "const [a,b] = process.argv.slice(2).map(Number);",
    "console.log(add({a,b}));",
  ].join("\n"));
  globalJr(author, cli, "build");
  const dist = join(author, "dist");
  const report = await readDocument(join(dist, "build.json"));
  assert(object(report) && object(report.files) && object(report.files["sum.mjs"]));
  const inputs = report.files["sum.mjs"].inputs;
  assert(Array.isArray(inputs));
  assert.deepEqual(inputs.sort(), ["main.mjs", "math.mjs"]);
  await copyFile(join(dist, "sum.mjs"), join(alone, "sum.mjs"));
  assert.equal(run(alone, "sum.mjs", "7", "2").trim(), "9");

  const feed = join(temp, "feed");
  globalJr(author, cli, "publish", dist, feed);
  const manifest = join(feed, "jr.yaml");
  const pin = await release(manifest, manifest);
  assert.deepEqual(pin?.exports.actions?.add, { ...action, module: "math.mjs#add" });
  const before = await readFile(manifest, "utf8");
  project.version = "2.0.0";
  await writeFile(file, JSON.stringify(project));
  globalJr(author, cli, "build");
  const artifact = join(dist, "math.mjs");
  const original = await readFile(artifact);
  await writeFile(artifact, "损坏的制品");
  assert.throws(() => globalJr(author, cli, "publish", dist, feed), { status: 1, stdout: "", stderr: /math\.mjs.*摘要/ });
  assert.equal(await readFile(manifest, "utf8"), before);
  // 失败不能占住版本号；恢复原制品后，同一版应可重试。
  await writeFile(artifact, original);
  globalJr(author, cli, "publish", dist, feed);
  assert.equal((await release(manifest, manifest))?.version, "2.0.0");
  console.log("两轮单文件双入口自构建、改名启动、异名共用与冲突检查、作者安装、JS 入口裁剪、动作声明与发布重试通过");
}
