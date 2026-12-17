// node workflows/install.ts
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { discover, queryEntries } from "../src/discovery.ts";
import { manageProject, selectProject } from "../src/install.ts";
import { loadProject } from "../src/project.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr install-"));
const home = join(dir.path, "home");
process.env.JR_HOME = home;
const feed = join(dir.path, "feed");
const source = "../feed/jr.yaml";
const manifest = join(feed, "jr.yaml");
const bin = join(home, "bin");
const windows = process.platform === "win32";
const launcher = (name: string) => join(bin, windows ? name + ".cmd" : name);
const link = launcher("stamp");

async function consumer(name: string, ref: string) {
  const file = join(dir.path, name, "jr.yaml");
  await mkdir(dirname(file));
  await writeFile(file, JSON.stringify({ plugins: { marker: ref }, devPlugins: { build: "./missing/jr.yaml" } }));
  return file;
}

const action = { module: "mark.mjs#mark", schema: { type: "string" }, slots: ["/get"],
  callbacks: { "/get": { schema: true, resultSchema: false } }, example: "marker.mark hello" };
function edition(n: number, cli = 'console.log(JSON.stringify([' + n + ', ...process.argv.slice(2)]));\n') {
  const code = 'export const mark = value => ({v: ' + n + ', value});\nexport default () => ' + n + ';\n';
  const files = { "mark.mjs": code, "cli.mjs": cli };
  const version = n + ".0.0";
  const entries = Object.fromEntries(Object.entries(files).map(([file, text]) =>
    [file, { url: "./" + version + "/" + file, sha256: hash("sha256", text) }]));
  const doc = { name: "stamp", version, description: "标记版本", exports: {
    actions: { mark: action, version: "mark.mjs" }, cli: { stamp: "cli.mjs" },
  }, artifacts: { default: entries } };
  return { files, doc };
}

async function publish(n: number) {
  const { doc, files } = edition(n);
  const dest = join(feed, doc.version);
  await mkdir(dest, { recursive: true });
  for (const [name, code] of Object.entries(files)) await writeFile(join(dest, name), code);
  await writeFile(manifest, JSON.stringify(doc));
}

async function check(file: string, expected: number, alias = "marker.") {
  const { registry } = await loadProject(file);
  for (const key of ["mark", "version"]) assert.equal(registry.get(alias + key)?.version, expected + ".0.0", key);
  const tasks = expand({ tasks: [
    { id: "named", run: { ["$" + alias + "mark"]: "hello" } },
    { id: "default", run: { ["$" + alias + "version"]: {} } },
  ] }, registry);
  assert.deepEqual(await createRuntime(registry).run(tasks, "verify"), [
    { id: "named", result: { v: expected, value: "hello" } }, { id: "default", result: expected },
  ]);
}

const a = await consumer("A", source);
const b = await consumer("B", source);
await publish(1);
await assert.rejects(selectProject(a, "marker", source), /global-jr install --project/);
await assert.rejects(manageProject("install", { source: "local" }, a), /--source/);
for (const file of [a, b]) await manageProject("install", {}, file);
await check(b, 1);
const { file: first } = await selectProject(a, "marker", source);
await publish(2);
await manageProject("update", { target: "marker" }, b);
await check(b, 2);
await check(a, 1);
await manageProject("install", { target: manifest }, a);
assert(!existsSync(join(home, "jr.lock")));
assert(!existsSync(join(home, "jr.yaml")));
await manageProject("use", { target: manifest });
assert(!existsSync(link));
await assert.rejects(selectProject(a, "marker", source, "3.0.0"), /global-jr install marker@3\.0\.0 --project/);
await unlink(join(dirname(first), "mark.mjs"));
await assert.rejects(selectProject(a, "marker", source), /1\.0\.0.*feed.*global-jr install --project/);
await unlink(manifest);
await manageProject("install", {}, a);
await check(a, 1);
await check(b, 2);
console.log("两项目独立更新、拒绝未安装版本、缺件拒绝换版及离线按锁补件通过。");

async function linked(n: number, name: "stamp" | "jr" | "global-jr" = "stamp") {
  const { stdout } = await promisify(execFile)(windows ? process.env.ComSpec! : name,
    windows ? ["/d", "/c", name + '.cmd "two words"'] : ["two words"], {
      cwd: dir.path, windowsHide: true, windowsVerbatimArguments: windows,
      env: { PATH: [bin, dirname(process.execPath), ...(windows ? [] : ["/usr/bin", "/bin"])].join(delimiter) },
    });
  assert.deepEqual(JSON.parse(stdout), [n, "two words"]);
}

await symlink(dir.path, bin, windows ? "junction" : "dir");
await assert.rejects(manageProject("link", { target: "stamp" }), /普通目录/);
await unlink(bin);
await mkdir(bin);
await writeFile(link, "existing command");
await assert.rejects(manageProject("link", { target: "stamp" }), /EEXIST/);
await assert.rejects(manageProject("unlink", { target: "stamp" }), /不是 jr 链接/);
assert.equal(await readFile(link, "utf8"), "existing command");
await unlink(link);
await manageProject("link", { target: "stamp" });
await linked(2);
// 同一份第二版制品交给两个项目，只更新 stamp。
const copy = join(feed, "other.yaml");
const { doc } = edition(2);
await writeFile(copy, JSON.stringify({ ...doc, name: "other", description: "相同内容的独立项目", exports: { actions: doc.exports.actions } }));
await manageProject("use", { target: copy });
await publish(3);
await manageProject("update", { target: "stamp" });
await linked(3);
await manageProject("unlink", { target: "stamp" });
assert(!existsSync(link));
const projects = await queryEntries("project", {});
assert(Array.isArray(projects));
assert.deepEqual(new Set(projects.map(({ name, version, description }) => [name, version, description])), new Set([
  ["stamp", "3.0.0", "标记版本"], ["other", "2.0.0", "相同内容的独立项目"],
]));
assert.deepEqual((await discover()).map(entry => entry.name), ["stamp"]);
console.log("独立命令冲突保护、参数传递、跟随本机更新、同摘要项目独立选版和解除链接后发现通过。");

// 普通项目也能分别导出这两个名字。复用上面已发布的不同版本，运行结果能区分链接目标。
async function tool(name: string, command: string, version: number) {
  const target = join(feed, name + ".yaml");
  const { doc } = edition(version);
  await writeFile(target, JSON.stringify({ ...doc, name, exports: { cli: { [command]: "cli.mjs" } } }));
  return target;
}
const one = await tool("one", "jr", 1);
await manageProject("use", { target: one });
await manageProject("link", { target: "jr" });
assert(!existsSync(launcher("global-jr")));
await assert.rejects(manageProject("link", { target: "global-jr" }), /公开命令名/);
await manageProject("use", { target: await tool("two", "global-jr", 2) });
await manageProject("link", { target: "global-jr" });
const duplicate = await tool("duplicate", "jr", 3);
await assert.rejects(manageProject("use", { target: duplicate }), /命令重名：jr/);
await linked(1, "jr");
await manageProject("unlink", { target: "jr" });
assert(!existsSync(launcher("jr")));
await linked(2, "global-jr");
await manageProject("unlink", { target: "global-jr" });
assert(!existsSync(launcher("global-jr")));
console.log("普通项目分别提供 jr 和 global-jr，独立链接、拒绝重名和独立解除通过。");

// 只替换 HTTPS 边界，其余解析、取件校验、落盘和运行均走真实入口。
const url = "https://fixture.invalid/feed/jr.yaml";
const remote = await consumer("remote", url);
const nativeFetch = globalThis.fetch;
try {
  const current = edition(1);
  // 本地第二版已入内容仓。只让远端 CLI 的字节和摘要不同，确保故障发生在取件时。
  const next = edition(2, 'console.log("remote v2");\n');
  const platform = process.platform + "-" + process.arch;
  const broken = { "other-platform": next.doc.artifacts.default };
  let mode = "first";
  const cliDownloads = new Set<string>();
  globalThis.fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/feed/jr.yaml") {
      const files = mode === "first" ? current.doc.artifacts.default : next.doc.artifacts.default;
      const artifacts = mode === "platform" ? broken : { [platform]: files, default: {} };
      return Response.json({ ...(mode === "first" ? current : next).doc, artifacts, plugins: { inner: "./child.yaml" } });
    }
    if (path === "/feed/child.yaml") return Response.json({ ...current.doc, name: "inner" });
    if (path === "/feed/2.0.0/cli.mjs") {
      cliDownloads.add(mode);
      if (mode === "interrupt") throw new Error("连接中断");
      if (mode === "digest") return new Response("wrong");
    }
    const match = /^\/feed\/([12])\.0\.0\/(mark|cli)\.mjs$/.exec(path);
    assert(match, path);
    const { files } = match[1] === "1" ? current : next;
    return new Response(match[2] === "mark" ? files["mark.mjs"] : files["cli.mjs"]);
  };
  await manageProject("install", {}, remote);
  const lock = join(dirname(remote), "jr.lock");
  const original = await readFile(lock, "utf8");
  assert.deepEqual(JSON.parse(original).plugins.marker.exports.actions.mark, action);
  await check(remote, 1);
  for (const [fault, reason] of [["interrupt", /连接中断/], ["platform", /平台/], ["digest", /摘要/]] as const) {
    mode = fault;
    await assert.rejects(manageProject("update", {}, remote), reason);
    assert.equal(cliDownloads.has(fault), fault !== "platform", fault);
    assert.equal(await readFile(lock, "utf8"), original);
    await check(remote, 1);
  }
  mode = "success";
  await manageProject("update", {}, remote);
  globalThis.fetch = async () => { throw new Error("离线"); };
  const { file: selected } = await selectProject(remote, "marker", url);
  await check(remote, 2);
  await check(selected, 1, "inner.");
  assert(!(await loadProject(remote)).registry.has("marker.inner.mark"));
} finally {
  globalThis.fetch = nativeFetch;
}
console.log("模拟 HTTPS 平台优先、内部锁版、下载中断、平台缺项和错摘要回退通过。");
