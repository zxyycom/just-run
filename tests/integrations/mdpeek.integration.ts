// node tests/integrations/mdpeek.integration.ts <mdpeek 发行目录> <同版插件包.tgz>
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { checkProjectExamples } from "../../plugins/declarations/examples.ts";
import { readProjectDefinition } from "../../src/manifest.ts";
import { readDocument } from "../../src/config.ts";
import { isStringArray, object } from "../../src/model.ts";

if (process.argv.length !== 4 || !process.argv[2] || !process.argv[3]) {
  throw new Error("请传入 mdpeek 发行目录和同版插件包 .tgz");
}
const release = resolve(process.argv[2]);
const manifest = await readDocument(join(release, "jr.yaml"));
assert(object(manifest) && manifest.name === "mdpeek" && typeof manifest.version === "string");
const { version } = manifest;
const root = resolve(import.meta.dirname, "../..");
const cli = join(root, "src/cli.ts");
const example = join(root, "examples/mdpeek/reader");
await using tmp = await mkdtempDisposable(join(tmpdir(), "jr mdpeek-"));
const app = join(tmp.path, "app");
const reader = join(tmp.path, "reader");
const outside = join(tmp.path, "outside");
const home = process.env.JR_HOME = join(tmp.path, "home");
const feed = join(home, "sources/local/mdpeek");
const env = {
  APPDATA: join(tmp.path, "roaming"), LOCALAPPDATA: join(tmp.path, "local"), PNPM_HOME: join(tmp.path, "pnpm"),
  XDG_CACHE_HOME: join(tmp.path, "cache"), XDG_CONFIG_HOME: join(tmp.path, "config"),
  COREPACK_ENABLE_NETWORK: "0", pnpm_config_offline: "true", pnpm_config_store_dir: join(tmp.path, "store"),
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: home, JR_INVOKED_AS: "global-jr",
  HOME: tmp.path, USERPROFILE: tmp.path, TMPDIR: tmp.path, TMP: tmp.path, TEMP: tmp.path,
};

function run(cwd: string, entry: string, ...args: string[]) {
  // 在无 jr.yaml 的目录从普通 jr 启动。管理操作和显式项目请求使用全局入口。
  const invocation = entry === cli && args[0] === "mdpeek" ? { ...env, JR_INVOKED_AS: "jr" } : env;
  const { error, status, stdout, stderr } = spawnSync(process.execPath, [entry, ...args],
    { cwd, env: invocation, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (error) throw error;
  return { status, stdout, stderr };
}
function jr(cwd: string, ...args: string[]): unknown {
  const { status, stdout, stderr } = run(cwd, cli, ...args);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}

// 两种交付方式均只取作者提供的制品。移开安装源后再做发现和调用。
await cp(release, feed, { recursive: true });
await cp(example, reader, { recursive: true });
await cp(example, app, { recursive: true });
await mkdir(outside);
for (const cwd of [outside, app]) {
  for (const file of ["a.md", "b.md"]) await copyFile(join(reader, file), join(cwd, file));
}
await copyFile(resolve(process.argv[3]), join(tmp.path, "plugin.tgz"));
await writeFile(join(app, "package.json"), JSON.stringify({ name: "reader", private: true }));
const appManifest = await readDocument(join(app, "jr.yaml"));
assert(object(appManifest) && object(appManifest.plugins));
appManifest.plugins.docs = { package: "mdpeek" };
await writeFile(join(app, "jr.yaml"), JSON.stringify(appManifest));
jr(app, "add", "../plugin.tgz", "--project", ".");
jr(reader, "install", "--project", ".");
assert(existsSync(join(reader, "jr.lock")));
jr(outside, "use", "mdpeek", "--source", "local");
await rename(feed, join(tmp.path, "offline"));
await rename(join(tmp.path, "plugin.tgz"), join(tmp.path, "offline.tgz"));

const checked = await checkProjectExamples(await readProjectDefinition(join(reader, "jr.yaml")));
assert(checked > 0, "使用项目缺少公开入口");
const pkg: unknown = JSON.parse(await readFile(join(app, "node_modules/mdpeek/package.json"), "utf8"));
assert(object(pkg) && object(pkg.bin) && typeof pkg.bin.mdpeek === "string");
assert.equal(pkg.name, manifest.name);
assert.equal(pkg.version, version);
const original = join(app, "node_modules/mdpeek", pkg.bin.mdpeek);
function compare(args: string[], code: number) {
  const expected = run(outside, original, ...args);
  assert.equal(expected.status, code, expected.stderr);
  assert.deepEqual(run(outside, cli, "mdpeek", ...args), expected);
  return expected;
}
compare(["--help"], 0);
compare(["a.md"], 0);
compare(["a.md", "b.md", "--links", "0", "--line-numbers"], 0);
const partial = compare(["a.md", "missing.md", "--probe", "0"], 1);
assert.match(partial.stderr, /missing\.md/);
const partialLayers: unknown = JSON.parse(partial.stdout);
assert(Array.isArray(partialLayers) && partialLayers.length === 1);
const text = compare(["a.md", "--links", "1"], 0);
assert.match(text.stdout, /^# A[\s\S]+3 Home\ta\.md/);
const budget = compare(["a.md", "--budget", "lines=1"], 1);
assert.equal(budget.stdout, "");
assert.match(budget.stderr, /lines=3 > 1/);
compare(["a.md", "--probe", "bad"], 2);
const probe = compare(["a.md", "--probe", "1"], 0);
const layers: unknown = JSON.parse(probe.stdout);
assert(Array.isArray(layers) && layers.length === 2 && object(layers[1]));
assert.equal(layers[1].newLinks, 1);
console.log("mdpeek", version, "插件包与目录发行命令的两路输出和退出码 0/1/2 一致");

const query = { file: "a.md", depth: 1 };
const reading = { text: text.stdout, diagnostics: text.stderr };
const tasks = [];
for (const [name, expected] of [["read", reading], ["probe", layers]] as const) {
  const info = jr(app, "plugin", "info", name, "--alias", "docs", "--kind", "action", "--project", ".");
  assert(object(info) && info.readOnly === true && info.version === version);
  assert.deepEqual(info.slots, ["/source"]);
  assert.deepEqual(info.example, { source: query });
  tasks.push({ id: name, run: { ["$docs." + name]: info.example }, expected });
}
await mkdir(join(app, "requests"));
await writeFile(join(app, "requests/a.md"), "请求目录不是读取根");
await writeFile(join(app, "requests/examples.json"), JSON.stringify({ tasks: tasks.map(({ id, run }) => ({ id, run })) }));
assert.deepEqual(jr(app, "run", "requests/examples.json"), tasks.map(({ id, expected }) => ({ id, result: expected })));

async function request(cwd: string, data: unknown) {
  await writeFile(join(cwd, "request.json"), JSON.stringify(data));
  return jr(cwd, "run", "request.json");
}
for (const cwd of [reader, app]) {
  assert.deepEqual(jr(cwd, "run", "sample.yaml"), [
    { id: "direct", result: reading }, { id: "upstream", result: reading }, { id: "probe", result: layers },
  ]);
  await writeFile(join(cwd, "missing.json"), JSON.stringify({ run: { $read: { file: "missing.md" } } }));
  const missing = run(cwd, cli, "run", "missing.json");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing\.md/);
}

// 外层先取标题，内层用自己的文件和深度探测，回到外层才取限额。
const left = { title: "入口", query, limit: 0 };
const right = { title: "关联页", query: { file: "b.md", depth: 0 }, limit: 2 };
const a = { title: "入口", result: { query, links: 1, reached: true }, limit: 0, fits: false };
const b = { title: "关联页", result: { query: right.query, links: 0, reached: true }, limit: 2, fits: true };
for (const cwd of [reader, app]) assert.deepEqual(await request(cwd, { tasks: [
  { id: "a", run: { $review: left } }, { id: "b", run: { $review: right } },
] }), [{ id: "a", result: a }, { id: "b", result: b }]);
console.log("本地安装、直接与上游供值、读取检查报告、并发与嵌套取参通过");

await writeFile(join(reader, "a.md"), "修订\n[缺](missing.md)");
const updated = await request(reader, { run: { $read: query } });
assert(Array.isArray(updated) && object(updated[0]) && object(updated[0].result));
assert.equal(updated[0].result.text, "修订\n[缺](missing.md)\n");
assert.match(String(updated[0].result.diagnostics), /missing\.md.*不存在/);
await writeFile(join(reader, "outside.json"), JSON.stringify({ run: { $read: { file: "../outside/a.md" } } }));
const denied = run(reader, cli, "run", "outside.json");
assert.equal(denied.status, 1);
assert.match(denied.stderr, /越出读取根目录/);

const windows = process.platform === "win32";
const bin = join(home, "bin");
const link = join(bin, windows ? "mdpeek.cmd" : "mdpeek");
assert(!existsSync(link));
const entries = jr(outside, "plugin", "list");
assert(Array.isArray(entries) && entries.length === 1);
const [tool] = entries;
assert(object(tool) && typeof tool.description === "string" && typeof tool.name === "string");
assert(!("example" in tool));
assert(tool.description.trim().length > 0);
assert.deepEqual([tool.kind, tool.name, tool.project, tool.version], ["cli", "mdpeek", "mdpeek", version]);
const info = jr(outside, "plugin", "info", tool.name);
assert(object(info) && info.name === tool.name && object(info.example) && isStringArray(info.example.args));
assert.deepEqual(run(outside, cli, info.name, ...info.example.args), probe);

jr(outside, "link", tool.name);
assert(existsSync(link));
const direct = spawnSync(windows ? process.env.ComSpec ?? "cmd.exe" : "mdpeek",
  windows ? ["/d", "/c", "mdpeek.cmd", "a.md", "--links", "1"] : ["a.md", "--links", "1"], {
    cwd: outside, encoding: "utf8", windowsHide: true, windowsVerbatimArguments: windows, timeout: 15_000,
    env: { PATH: [bin, dirname(process.execPath), ...(windows ? [] : ["/usr/bin", "/bin"])].join(delimiter) },
  });
if (direct.error) throw direct.error;
assert.deepEqual({ status: direct.status, stdout: direct.stdout, stderr: direct.stderr }, text);
jr(outside, "unlink", tool.name);
assert(!existsSync(link));
assert.deepEqual(run(outside, cli, tool.name, "a.md", "--links", "1"), text);
console.log("项目外离线发现与帮助、默认无链接、显式链接和解除后调用通过");
