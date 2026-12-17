// node workflows/build.ts；需要 PATH 中的 Bun，全部产物和本机选择只落在临时目录。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtempDisposable, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readDocument } from "../src/config.ts";
import { release } from "../src/install-release.ts";
import { object } from "../src/model.ts";

const root = resolve(import.meta.dirname, "..");
await using sandbox = await mkdtempDisposable(join(tmpdir(), "jr build-"));
const temp = sandbox.path;
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: join(temp, "home"),
  HOME: temp, USERPROFILE: temp, TEMP: temp, TMP: temp, TMPDIR: temp,
};
function run(cwd: string, entry: string, ...args: string[]) {
  return execFileSync(process.execPath, [entry, ...args], {
    cwd, env, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  });
}

{
  const first = join(temp, "out-1");
  const second = join(temp, "out-2");
  const alone = join(temp, "alone");
  const notesProject = join(root, "examples/command-tree");
  await mkdir(alone);
  async function verifyBuild(out: string) {
    assert.deepEqual((await readdir(out)).sort(), ["build.json", "global-jr.min.mjs", "just-run.min.mjs"]);
    const report = JSON.parse(await readFile(join(out, "build.json"), "utf8"));
    for (const [name, file] of [["jr", "just-run.min.mjs"], ["global-jr", "global-jr.min.mjs"]]) {
      assert.equal(report.exports.cli[name].module, file);
      const inputs: string[] = report.files[file].inputs;
      assert(inputs.includes("jr.yaml"));
      assert(!inputs.some(path => path.includes(".build-") || path.startsWith("plugins/generate/")));
    }
    const local = out + "-a.mjs";
    const cli = out + "-b.mjs";
    await copyFile(join(out, "just-run.min.mjs"), local);
    await copyFile(join(out, "global-jr.min.mjs"), cli);
    assert.equal(run(notesProject, local, "notes", "count", "hello").trim(), "5");
    const args = ["--config", join(root, "examples/local.yaml"), "count", "hello"];
    assert.equal(JSON.parse(run(notesProject, cli, "preview", ...args))[0].input, "hello");
    assert.equal(JSON.parse(run(notesProject, cli, "run", ...args))[0].result, 5);
    return cli;
  }
  // 第一轮直接执行作者请求，第二轮只用上一轮改名后的全局入口。
  run(temp, join(root, "scripts/build.ts"), first);
  const builder = await verifyBuild(first);
  run(root, builder, "build", second);
  const cli = await verifyBuild(second);
  assert.match(run(alone, cli, "--help"), /Just Run/);

  // 根项目的自定义 build 可以从源码加载 pack。用另一个项目验证单文件自带的构建能力。
  const notes = join(temp, "notes");
  run(notesProject, cli, "build", notes);
  assert.equal(run(alone, join(notes, "notes.mjs"), "count", "hello").trim(), "5");

  // 源码目录与构建插件同名的普通工具，不需要提供下一轮构建用的运行时。
  const tool = join(temp, "tool");
  const modules = join(tool, "plugins/build");
  await mkdir(modules, { recursive: true });
  await writeFile(join(tool, "jr.yaml"), "exports: {cli: {tool: {call: ./plugins/build/index.ts}}}");
  await writeFile(join(modules, "composition.ts"), "export const value = 42;");
  await writeFile(join(modules, "index.ts"), 'import { value } from "./composition.ts"; export default () => value;');
  run(tool, cli, "build");
  assert.equal(run(alone, join(tool, "dist/tool.mjs")).trim(), "42");

  // 携带构建运行时不接管启动。只有显式声明的命令才调用指定模块的 start。
  const runtime = join(root, "plugins/build/standalone.ts");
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
  run(tool, cli, "build");
  assert.equal(run(alone, join(tool, "dist/jr.mjs")).trim(), "42");
  assert.deepEqual(JSON.parse(run(alone, join(tool, "dist/renamed.mjs"))), ["42"]);
  assert.deepEqual(JSON.parse(run(alone, join(tool, "dist/custom.mjs"))), ["42", options]);
  for (const invalid of [{ module: launch.module, options: {} }, { ...launch, options: [] }, { ...launch, options: null }]) {
    await writeFile(join(tool, "jr.yaml"), JSON.stringify({ ...toolManifest, buildRuntime: { custom: invalid } }));
    assert.throws(() => run(tool, cli, "build"), { status: 1, stderr: /buildRuntime\.custom\.options/ });
  }
  await writeFile(join(tool, "jr.yaml"), JSON.stringify(toolManifest));
  await writeFile(join(modules, "launch.mjs"), "export const wrong = 1;");
  assert.throws(() => run(tool, cli, "build"), { status: 1, stderr: /exports\.cli\.renamed.*构建失败/ });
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
  run(author, cli, "build");
  const dist = join(author, "dist");
  const report = await readDocument(join(dist, "build.json"));
  assert(object(report) && object(report.files) && object(report.files["sum.mjs"]));
  const inputs = report.files["sum.mjs"].inputs;
  assert(Array.isArray(inputs));
  assert.deepEqual(inputs.sort(), ["main.mjs", "math.mjs"]);
  await copyFile(join(dist, "sum.mjs"), join(alone, "sum.mjs"));
  assert.equal(run(alone, "sum.mjs", "7", "2").trim(), "9");

  const feed = join(temp, "feed");
  run(author, cli, "publish", dist, feed);
  const manifest = join(feed, "jr.yaml");
  const pin = await release(manifest, manifest);
  assert.deepEqual(pin?.exports.actions?.add, { ...action, module: "math.mjs#add" });
  const before = await readFile(manifest, "utf8");
  project.version = "2.0.0";
  await writeFile(file, JSON.stringify(project));
  run(author, cli, "build");
  const artifact = join(dist, "math.mjs");
  const original = await readFile(artifact);
  await writeFile(artifact, "损坏的制品");
  assert.throws(() => run(author, cli, "publish", dist, feed), /math\.mjs.*摘要/);
  assert.equal(await readFile(manifest, "utf8"), before);
  // 失败不能占住版本号；恢复原制品后，同一版应可重试。
  await writeFile(artifact, original);
  run(author, cli, "publish", dist, feed);
  assert.equal((await release(manifest, manifest))?.version, "2.0.0");
  console.log("两轮双入口自构建、改名启动、启动参数、JS 入口裁剪、动作声明与发布失败后同版重试通过");
}
