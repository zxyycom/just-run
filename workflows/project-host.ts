// node workflows/project-host.ts：两个回环站点都从 job-1 编号，查错站不能靠结果相同蒙混过关。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import { appendFile, mkdtempDisposable, readFile, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { upstream } from "../examples/generate/upstream.ts";
import { readDocument } from "../src/config.ts";
import { openHost } from "../src/host.ts";
import { installedSource, manageProject } from "../src/install.ts";
import { object } from "../src/model.ts";
import { loadProject } from "../src/project.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-project-host-"));
await using first = await upstream();
await using second = await upstream();
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
process.env.JR_GENERATE_ROOT = file("blobs");
const project = file("jr.yaml");
const service = file("service.json");
const source = "./feed.yaml";
const target = { project: "./jr.yaml", alias: "media", action: "generate" };
const limits = { submit: 1 };
await writeFile(project, JSON.stringify({ plugins: { media: source }, limits }));
await writeFile(service, JSON.stringify({
  state: "state.json", log: "events.log", init: { plugins: { shot: target }, limits },
  catalog: { next: { ...target, version: "2.0.0" } },
}));

const author = resolve(import.meta.dirname, "../plugins/generate/jr.yaml");
const doc = await readDocument(author);
assert(object(doc) && object(doc.exports) && object(doc.exports.actions));
const action = doc.exports.actions.generate;
assert(object(action) && typeof action.module === "string");
const entry = resolve(dirname(author), action.module);
const artifact = "loopback.mjs";
const manifest = { ...doc, exports: { actions: { generate: { ...action, module: artifact } } } };

async function release(version: string, site: typeof first) {
  const url = version + ".mjs";
  await promisify(execFile)("bun", [
    "--no-env-file", "build", entry, "--target=node", "--format=esm", "--outfile=" + file(url),
    "--define=process.env.JR_GENERATE_PORT=" + new URL(site.origin).port,
  ], { windowsHide: true });
  const sha256 = hash("sha256", await readFile(file(url)));
  return { ...manifest, version, artifacts: { default: { [artifact]: { url, sha256 } } } };
}

async function install(data: unknown, command = "update") {
  await writeFile(file(source), JSON.stringify(data));
  await manageProject(command, [], project);
}

type Host = Awaited<ReturnType<typeof openHost>>;
async function plugins(host: Host) {
  const inspection = await host.manage("inspect", {});
  assert("plugins" in inspection);
  return inspection.plugins;
}

async function done(host: Host, id: string, version: string, job: string) {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (view.status !== "running" && view.status !== "queued") {
      assert.partialDeepStrictEqual(view.items[0], { status: "done", version, result: { id: job } });
      return;
    }
    if (Date.now() > end) assert.fail("等待超时：" + JSON.stringify(view));
    await delay(10);
  }
}

const v1 = await release("1.0.0", first);
const v2 = await release("2.0.0", second);
await install(v1, "install");
const original = await installedSource(project, "media", source);
assert(original);
const oldModule = join(dirname(original), artifact);
const polling = Promise.withResolvers<string>();
first.hooks.gate = async (phase, response, path) => {
  if (phase !== "poll") return;
  polling.resolve(path);
  await once(response, "close");
};
const shot = { run: { $shot: { prompt: "synthetic" } } };
let host = await openHost(service);
try {
  await assert.rejects(host.submit("bad", { run: { $shot: { prompt: "x", origin: second.origin } } }), { statusCode: 400 });
  await host.submit("old", shot);
  assert.equal(await Promise.race([polling.promise, delay(5000, null, { ref: false })]), "/history/job-1");
  await install(v2);
  // 首次激活还没有宿主摘要，必须先核实安装件。按锁补齐后再试。
  const current = await installedSource(project, "media", source);
  assert(current);
  await appendFile(join(dirname(current), artifact), "\n// changed");
  const activate = () => host.manage("register", { name: "shot", alias: "next" });
  await assert.rejects(activate(), { statusCode: 409 });
  await manageProject("install", [], project);
  const { registry } = await loadProject(project);
  const local = createRuntime(registry, [], createScheduler(limits));
  await local.run(expand({ run: { "$media.generate": { prompt: "local" } } }, registry), "local");
  assert.partialDeepStrictEqual(second.submissions[0], { prompt: { "1": { inputs: { text: "local" } } } });
  assert.deepEqual(await plugins(host), [
    { name: "shot", version: "1.0.0", active: true, available: true },
  ]);
  await activate();
} finally {
  await host.close();
  first.hooks.gate = undefined;
}

async function isolated(id: string, submissions: number) {
  const serviceHost = await openHost(service);
  try {
    const old = await serviceHost.query("old");
    assert.equal(old.status, "unconfirmed");
    assert.match("error" in old.items[0] ? old.items[0].error : "", /shot@1\.0\.0/);
    assert.deepEqual(await plugins(serviceHost), [
      { name: "shot", version: "1.0.0", active: false, available: false },
      { name: "shot", version: "2.0.0", active: true, available: true },
    ]);
    // 每种故障都提交新单，避免同号重放把上次成功的回执当成这次的执行。
    await serviceHost.submit(id, shot);
    await done(serviceHost, id, "2.0.0", "job-" + submissions);
  } finally {
    await serviceHost.close();
  }
  assert.deepEqual([first.calls.submits, first.calls.polls, second.calls.submits], [1, 1, submissions]);
}

await rename(oldModule, file("held"));
await isolated("missing", 2);
await rename(file("held"), oldModule);

// 同来源同版本换件，新安装本身摘要正确，仍须在 import 前被旧任务的冻结摘要拦住。
const replacement = 'import { writeFileSync } from "node:fs"; writeFileSync(new URL("loaded", import.meta.url), "1"); export default () => 0;';
await writeFile(file("changed.mjs"), replacement);
const changed = { url: "changed.mjs", sha256: hash("sha256", replacement) };
process.env.JR_HOME = file("replacement-home");
await manageProject("install", [], project);
await install({ ...v1, artifacts: { default: { [artifact]: changed } } });
const other = await installedSource(project, "media", source);
assert(other);
await isolated("changed", 3);
await assert.rejects(stat(join(dirname(other), "loaded")), { code: "ENOENT" });

// 回到原缓存，使用方锁仍指向第二版；恢复旧单必须按原来源和精确版本找回第一版。
process.env.JR_HOME = file("home");
await install(v2);
host = await openHost(service);
try {
  await done(host, "old", "1.0.0", "job-1");
  assert.deepEqual([first.calls.submits, first.calls.polls, first.calls.downloads], [1, 2, 1]);
  assert.deepEqual([second.calls.submits, second.calls.polls], [3, 3]);
  console.log("旧版 job-1 提交 1、查单 2、取件 1；新版本地提交 1，缺件、同版换件期间托管各完成 1 单。");
} finally {
  await host.close();
}
