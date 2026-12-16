// node workflows/build.ts；需要 PATH 中的 Bun，全部产物和本机选择只落在临时目录。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readDocument } from "../src/config.ts";
import { release } from "../src/install-release.ts";
import { object } from "../src/model.ts";

const root = resolve(import.meta.dirname, "..");
const temp = await mkdtemp(join(tmpdir(), "jr build-"));
const env = { ...process.env, JR_HOME: join(temp, "home") };
function run(cwd: string, entry: string, ...args: string[]) {
  return execFileSync(process.execPath, [entry, ...args], {
    cwd, env, encoding: "utf8", stdio: "pipe", windowsHide: true,
  });
}

try {
  let cli = join(root, "src/cli.ts");
  const first = join(temp, "out-1");
  const second = join(temp, "out-2");
  for (const out of [first, second]) {
    console.log(cli, "build", out);
    run(root, cli, "build", out);
    cli = join(out, "just-run.min.mjs");
    assert((await readFile(join(out, "generate.mjs"))).length);
    const args = ["--config", "examples/local.yaml", "count", "hello"];
    assert.equal(JSON.parse(run(root, cli, "preview", ...args))[0].input, "hello");
    assert.equal(JSON.parse(run(root, cli, "run", ...args))[0].result, 5);
  }
  const alone = join(temp, "alone");
  await mkdir(alone);
  await copyFile(cli, join(alone, "jr.mjs"));
  assert.match(run(alone, "jr.mjs", "--help"), /Just Run/);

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
  console.log("两轮自构建、独立启动、JS 入口裁剪、动作声明与发布失败后同版重试通过");
} finally {
  await rm(temp, { recursive: true, force: true });
}
