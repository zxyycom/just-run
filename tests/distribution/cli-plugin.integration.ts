// node tests/distribution/cli-plugin.integration.ts；从已安装的插件构建命令，在工具目录外对照运行。
import { sourceLauncher as src } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, copyFile, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { object } from "../../plugins/contracts/model.ts";
import { helpExamples } from "../support/help.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr cli-"));
const root = join(import.meta.dirname, "../..");
const home = join(temp.path, "home");
const app = join(temp.path, "tools");
const standalone = join(temp.path, "greet.mjs");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: home,
  HOME: temp.path, USERPROFILE: temp.path, TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path,
};

function run(cwd: string, entry: string, args: string[], as?: "jr" | "global-jr") {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [entry, ...args], {
    cwd, windowsHide: true, encoding: "utf8", env: { ...env, JR_INVOKED_AS: as }, timeout: 45_000,
  });
  if (error) throw error;
  return { status, stdout, stderr };
}
function global(cwd: string, entry: string, ...args: string[]) {
  const { status, stdout, stderr } = run(cwd, entry, args, "global-jr");
  assert.equal(status, 0, stderr);
  return stdout;
}

await mkdir(app);
const dist = join(temp.path, "dist");
const plugin = join(temp.path, "cli-source");
await cp(join(root, "plugins/cli"), plugin, {
  recursive: true, filter: source => basename(source) !== "node_modules",
});
const feed = join(home, "sources/local/cli");
global(plugin, src, "build", dist);
global(plugin, src, "publish", dist, feed);
await writeFile(join(app, "jr.yaml"), `name: greeter
version: 1.0.0
description: 问候
plugins:
  flags: {project: cli}
exports:
  actions:
    greet:
      module: ./messages.mjs#greet
      schema:
        type: object
        required: [who, count]
        properties:
          who: {type: string}
          count: {type: integer}
  cli:
    greet: {module: ./command.yaml, output: terminal}
`);
await writeFile(join(app, "messages.mjs"), `export function greet({who, count, loud}) {
  if (who === "missing") throw new Error("找不到人");
  return (who + (loud ? "!" : ".") + "\\n").repeat(count);
}`);
await writeFile(join(app, "command.yaml"), `run:
  $flags.command:
    name: greet
    args: {$input: {}}
    positional: [who]
    options:
      times: {type: integer, field: count, default: 1}
      loud: {type: boolean}
      quiet: {type: boolean}
    exclusive: [loud, quiet]
    action: {$greet: {}}
`);
global(app, src, "install", "--project", ".");
const info: unknown = JSON.parse(global(app, src, "project", "info", "flags", "--project", "."));
assert(object(info) && typeof info.directory === "string" && object(info.documentation));
const { status, entry } = info.documentation;
assert.equal(status, "available", "使用方应能通过 JR 找到 CLI 说明");
assert(typeof entry === "string" && (await readFile(entry, "utf8")).trim());

const example = join(temp.path, "example");
await cp(join(info.directory, "examples/command-tree"), example, { recursive: true });
function notes(...args: string[]) {
  const result = run(example, src, ["notes", ...args], "jr");
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

assert.equal(notes("title", "format", "Quick start", "--upper"), "QUICK START\n");
assert.equal(notes("count", "  Notes  "), "5\n");
const commands = helpExamples(notes("title", "format", "--help=cli"));
assert(commands.includes('jr notes title format "Quick start" --upper'), "笔记帮助应给出可直接复制的命令");

function verify(runGreet: (...args: string[]) => ReturnType<typeof run>) {
  assert.deepEqual(runGreet("A B", "--loud", "--times", "2"), { status: 0, stdout: "A B!\nA B!\n", stderr: "" });
  assert.deepEqual(runGreet("--", "-x"), { status: 0, stdout: "-x.\n", stderr: "" });
  const usage = runGreet("--help");
  assert.equal(usage.status, 0);
  assert.match(usage.stdout, /greet <who>.*--times/s);
  const invalid = runGreet("world", "--times", "2.5");
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /--times/);
  const conflict = runGreet("world", "--loud", "--quiet");
  assert.equal(conflict.status, 2);
  assert.equal(conflict.stdout, "");
  assert.match(conflict.stderr, /--loud.*--quiet/);
  assert.deepEqual(runGreet("missing"), { status: 1, stderr: "找不到人\n", stdout: "" });
}
verify((...args) => run(app, src, ["greet", ...args], "jr"));
global(root, src, "build", join(temp.path, "jr"));
const jr = join(temp.path, "jr/just-run.min.mjs");
global(app, jr, "build");
await copyFile(join(app, "dist/greet.mjs"), standalone);
global(app, jr, "publish");
const manifest = join(app, "feed/jr.yaml");
await rename(home, join(temp.path, "offline"));
global(temp.path, jr, "use", manifest);
await rename(app, join(temp.path, "old"));
assert.equal(global(temp.path, jr, "greet", "world"), "world.\n");
verify((...args) => run(temp.path, standalone, args));
console.log("CLI 插件：普通函数、参数映射、帮助、三种退出状态、跨项目构建和离线安装通过");
