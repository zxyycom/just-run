// node workflows/project-host.ts：用两版本机发行件核对配置绑定与旧单恢复。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdtempDisposable, readFile, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import { manageProject, selectProject } from "../src/install.ts";
import { loadProject } from "../src/project.ts";
import { runAction } from "../src/structured.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-project-host-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
const project = file("jr.yaml");
const service = file("service.json");
const source = "./feed.yaml";
const target = { project: "./jr.yaml", alias: "worker", action: "run" };
await writeFile(project, JSON.stringify({ plugins: { worker: source } }));
await writeFile(service, JSON.stringify({
  state: "state.json", log: "events.log", init: { plugins: { job: target } },
  catalog: { next: { ...target, version: "2.0.0" } },
}));

const artifact = "job.mjs";
const manifest = {
  name: "worker",
  exports: { actions: { run: { module: artifact, schema: { type: "string" } } } },
};

async function release(version: string, fixture: string) {
  const url = version + ".mjs";
  await copyFile(new URL("./support/" + fixture, import.meta.url), file(url));
  const sha256 = hash("sha256", await readFile(file(url)));
  return { ...manifest, version, artifacts: { default: { [artifact]: { url, sha256 } } } };
}

async function install(data: unknown, command: "install" | "update" = "update") {
  await writeFile(file(source), JSON.stringify(data));
  await manageProject(command, {}, project);
}

type Host = Awaited<ReturnType<typeof openHost>>;
async function plugins(host: Host) {
  const inspection = await host.manage("inspect", {});
  assert("plugins" in inspection);
  return inspection.plugins;
}

async function done(host: Host, id: string, version: string, result: unknown) {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (view.status !== "running" && view.status !== "queued") {
      assert.partialDeepStrictEqual(view, { status: "done", items: [{ version, result }] });
      return;
    }
    if (Date.now() > end) assert.fail("等待超时：" + JSON.stringify(view));
    await delay(10);
  }
}

// 第一版保存原单后等待关停；第二版直接返回输入长度。两版各自在安装目录记录调用。
const v1 = await release("1.0.0", "host-job.mjs");
const v2 = await release("2.0.0", "service.mjs");
await install(v1, "install");
const { file: original, pin: originalPin } = await selectProject(project, "worker", source);
assert.equal(originalPin?.version, "1.0.0");
const oldModule = join(dirname(original), artifact);
const calls = (manifest: string) => readFile(join(dirname(manifest), "calls"), "utf8");
// 在模块顶层留下可观察的副作用；仅注册失败，不能证明拒绝发生在 import 前。
const markLoaded = 'import { writeFileSync as mark } from "node:fs"; mark(new URL("loaded", import.meta.url), "1");';
async function notLoaded(manifest: string) {
  await assert.rejects(stat(join(dirname(manifest), "loaded")), { code: "ENOENT" });
}
let host = await openHost(service);
try {
  await assert.rejects(host.submit("bad", { run: { $job: 42 } }), { statusCode: 400, message: /job.*schema/ });
  await assert.rejects(host.query("bad"), { statusCode: 404 });
  await assert.rejects(calls(original), { code: "ENOENT" });
  await Promise.all([
    once(process, "jr-job-saved", { signal: AbortSignal.timeout(5000) }),
    host.submit("old", { run: { $job: "original" } }),
  ]);
  await install(v2);
  // 首次激活还没有宿主摘要，必须先核实安装件。按锁补齐后再试。
  const { file: current, pin: currentPin } = await selectProject(project, "worker", source);
  assert.equal(currentPin?.version, "2.0.0");
  // 只替换当前版本的目录项，不能写入与内容仓共享的只读硬链。
  const module = join(dirname(current), artifact);
  const intact = file("intact.mjs");
  await rename(module, intact);
  await writeFile(module, await readFile(intact, "utf8") + "\n" + markLoaded, { flag: "wx", mode: 0o400 });
  const activate = () => host.manage("register", { name: "job", alias: "next" });
  await assert.rejects(activate(), { statusCode: 409, message: /注册失败/ });
  await notLoaded(current);
  assert.deepEqual(await plugins(host), [
    { name: "job", version: "1.0.0", active: true, available: true },
  ]);
  await manageProject("install", {}, project);
  const { registry } = await loadProject(project);
  assert.equal(await runAction("worker.run", "local", registry), 5);
  assert.equal(await calls(current), "local;");
  await activate();
  assert.deepEqual((await plugins(host)).filter(p => p.active), [
    { name: "job", version: "2.0.0", active: true, available: true },
  ]);
} finally {
  await host.close();
}

async function isolated(id: string, expectedCalls: string) {
  const serviceHost = await openHost(service);
  try {
    const old = await serviceHost.query("old");
    assert.equal(old.status, "unconfirmed");
    assert.match("error" in old.items[0] ? old.items[0].error : "", /job@1\.0\.0/);
    const entries = await plugins(serviceHost);
    assert.deepEqual(entries.sort((a, b) => a.version.localeCompare(b.version)), [
      { name: "job", version: "1.0.0", active: false, available: false },
      { name: "job", version: "2.0.0", active: true, available: true },
    ]);
    // 每种故障都提交新单，避免同号重放把上次成功的回执当成这次的执行。
    await serviceHost.submit(id, { run: { $job: id } });
    await done(serviceHost, id, "2.0.0", id.length);
  } finally {
    await serviceHost.close();
  }
  assert.equal(await calls(original), "start;");
  const current = await selectProject(project, "worker", source, "2.0.0");
  assert.equal(await calls(current.file), expectedCalls);
}

await rename(oldModule, file("held"));
await isolated("missing", "local;missing;");
await rename(file("held"), oldModule);

// 同来源同版本换件，新安装本身摘要正确，仍须在 import 前被旧任务的冻结摘要拦住。
const replacement = markLoaded + " export default () => 0;";
await writeFile(file("changed.mjs"), replacement);
const changed = { url: "changed.mjs", sha256: hash("sha256", replacement) };
process.env.JR_HOME = file("replacement-home");
await manageProject("install", {}, project);
await install({ ...v1, artifacts: { default: { [artifact]: changed } } });
const { file: other, pin: otherPin } = await selectProject(project, "worker", source);
assert.equal(otherPin?.version, "1.0.0");
await isolated("changed", "changed;");
await notLoaded(other);

// 回到原缓存，使用方锁仍指向第二版；恢复旧单必须按原来源和精确版本找回第一版。
process.env.JR_HOME = file("home");
await install(v2);
host = await openHost(service);
try {
  await done(host, "old", "1.0.0", { id: "job-1", input: "original" });
  assert.equal(await calls(original), "start;resume:job-1;");
  console.log("旧版执行 1 次、按 job-1 接续 1 次；新版本地执行 1 次，缺件、同版换件期间托管各完成 1 单。");
} finally {
  await host.close();
}
