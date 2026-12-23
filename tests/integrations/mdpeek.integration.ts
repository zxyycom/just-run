// node tests/integrations/mdpeek.integration.ts <mdpeek 0.1.0 源码目录>；使用该目录已构建的命令作对照。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { readDocument } from "../../src/config.ts";
import { isStringArray, object } from "../../src/model.ts";

if (!process.argv[2]) throw new Error("请传入已构建的 mdpeek 0.1.0 源码目录");
const source = resolve(process.argv[2]);
const original = join(source, "dist/mdpeek.min.mjs");
const root = resolve(import.meta.dirname, "../..");
const cli = join(root, "src/cli.ts");
const example = join(root, "examples/mdpeek");
await using tmp = await mkdtempDisposable(join(tmpdir(), "jr mdpeek-"));
const author = join(tmp.path, "author");
const reader = join(tmp.path, "reader");
const outside = join(tmp.path, "outside");
const feed = join(tmp.path, "feed");
const home = join(tmp.path, "home");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: home, JR_INVOKED_AS: "global-jr",
  HOME: tmp.path, USERPROFILE: tmp.path, TMPDIR: tmp.path, TMP: tmp.path, TEMP: tmp.path,
};

function run(cwd: string, entry: string, ...args: string[]) {
  const { error, status, stdout, stderr } = spawnSync(process.execPath, [entry, ...args],
    { cwd, env, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (error) throw error;
  return { status, stdout, stderr };
}
function jr(cwd: string, ...args: string[]): unknown {
  const { status, stdout, stderr } = run(cwd, cli, ...args);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}

const manifest = await readDocument(join(example, "jr.yaml"));
assert(object(manifest) && object(manifest.exports) && object(manifest.exports.cli));
const pkg: unknown = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
assert(object(pkg));
assert.equal(pkg.name, "mdpeek");
assert.equal(pkg.version, manifest.version);
await mkdir(author);
assert(object(manifest.exports.cli.mdpeek));
manifest.exports.cli.mdpeek.module = join(source, "src/cli.ts");
await writeFile(join(author, "jr.yaml"), JSON.stringify(manifest));
await copyFile(join(example, "probe.mjs"), join(author, "probe.mjs"));
jr(author, "build");
jr(author, "publish", "dist", feed);

// 目录内只有独立命令和两份输入，原命令与新制品在同一读取根对照。
await mkdir(outside);
for (const file of ["a.md", "b.md"]) await copyFile(join(example, "reader", file), join(outside, file));
const standalone = join(outside, "mdpeek.mjs");
await copyFile(join(author, "dist/mdpeek.mjs"), standalone);
function compare(args: string[], code: number) {
  const expected = run(outside, original, "a.md", ...args);
  assert.equal(expected.status, code, expected.stderr);
  assert.deepEqual(run(outside, standalone, "a.md", ...args), expected);
  return expected;
}
const text = compare(["--links", "1"], 0);
assert.match(text.stdout, /L1  # A[\s\S]+3 Home\ta\.md/);
const budget = compare(["--budget", "lines=1"], 1);
assert.equal(budget.stdout, "");
assert.match(budget.stderr, /lines=3 > 1/);
const invalid = compare(["--probe", "bad"], 2);
const probe = compare(["--probe", "1"], 0);
const layers: unknown = JSON.parse(probe.stdout);
assert(Array.isArray(layers) && layers.length === 2 && object(layers[1]));
assert.equal(layers[1].newLinks, 1);
console.log("mdpeek 0.1.0：独立命令正文、引用、探测、预算和参数错误（0/1/2）与原命令一致");
await rename(standalone, join(tmp.path, "standalone.mjs"));

await cp(join(example, "reader"), reader, { recursive: true });
jr(reader, "install", "--project", ".");
assert(existsSync(join(reader, "jr.lock")));
const query = { file: "a.md", depth: 1 };
async function request(data: unknown) {
  await writeFile(join(reader, "request.json"), JSON.stringify(data));
  return jr(reader, "run", "request.json");
}
const rows = await request({ tasks: [
  { id: "direct", run: { "$docs.probe": { source: query } } },
  { id: "upstream", run: { $read: query } },
] });
assert.deepEqual(rows, [{ id: "direct", result: layers }, { id: "upstream", result: layers }]);

// 外层先取标题，内层用自己的文件和深度探测，回到外层才取限额。
const left = { title: "入口", query, limit: 0 };
const right = { title: "关联页", query: { file: "b.md", depth: 0 }, limit: 2 };
const a = { title: "入口", result: { query, links: 1, reached: true }, limit: 0, fits: false };
const b = { title: "关联页", result: { query: right.query, links: 0, reached: true }, limit: 2, fits: true };
assert.deepEqual(await request({ run: { $review: left } }), [{ id: "default", result: a }]);
assert.deepEqual(await request({ run: { $review: right } }), [{ id: "default", result: b }]);
assert.deepEqual(await request({ tasks: [
  { id: "a", run: { $review: left } }, { id: "b", run: { $review: right } },
] }), [{ id: "a", result: a }, { id: "b", result: b }]);
console.log("本地安装、直接与上游供值、读取检查报告、并发与嵌套取参通过");

const windows = process.platform === "win32";
const bin = join(home, "bin");
const link = join(bin, windows ? "mdpeek.cmd" : "mdpeek");
jr(outside, "use", join(feed, "jr.yaml"));
await rename(feed, join(tmp.path, "offline"));
assert(!existsSync(link));
const entries = jr(outside, "plugin", "list");
assert(Array.isArray(entries) && entries.length === 1);
const [tool] = entries;
assert(object(tool) && typeof tool.description === "string" && typeof tool.name === "string");
assert(!("example" in tool));
assert.match(tool.description, /阅读 Markdown 及关联文档/);
assert.deepEqual([tool.kind, tool.name, tool.project, tool.version], ["cli", "mdpeek", "mdpeek", "0.1.0"]);
const info = jr(outside, "plugin", "info", tool.name);
assert(object(info) && info.name === tool.name && object(info.example) && isStringArray(info.example.args));
assert.deepEqual(info.example, { args: ["a.md", "--probe", "1"] });
assert.deepEqual(run(outside, cli, info.name, ...info.example.args), probe);
assert.deepEqual(run(outside, cli, tool.name, "a.md", "--probe", "bad"), invalid);

jr(outside, "link", tool.name);
assert(existsSync(link));
const direct = spawnSync(windows ? process.env.ComSpec! : "mdpeek",
  windows ? ["/d", "/c", "mdpeek.cmd a.md --links 1"] : ["a.md", "--links", "1"], {
    cwd: outside, encoding: "utf8", windowsHide: true, windowsVerbatimArguments: windows, timeout: 15_000,
    env: { PATH: [bin, dirname(process.execPath), ...(windows ? [] : ["/usr/bin", "/bin"])].join(delimiter) },
  });
if (direct.error) throw direct.error;
assert.deepEqual({ status: direct.status, stdout: direct.stdout, stderr: direct.stderr }, text);
jr(outside, "unlink", tool.name);
assert(!existsSync(link));
assert.deepEqual(run(outside, cli, tool.name, "a.md", "--links", "1"), text);
console.log("项目外离线发现与帮助、默认无链接、显式链接和解除后调用通过");
