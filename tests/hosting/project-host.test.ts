import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { once } from "node:events";
import { copyFile, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { manageProject } from "../../plugins/install/install.ts";
import { selectProject } from "../../plugins/sources/source.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";

const source = "./feed.yaml";
const target = { project: "./jr.yaml", alias: "worker", action: "run" };
const artifact = "job.mjs";
const manifest = {
  name: "worker",
  exports: { actions: { run: { module: artifact, schema: { type: "string" } } } },
};
const calls = (manifest: string) => readFile(join(dirname(manifest), "calls"), "utf8");
// 在模块顶层留下可观察的副作用；仅注册失败，不能证明拒绝发生在 import 前。
const markLoaded = 'import { writeFileSync as mark } from "node:fs"; mark(new URL("loaded", import.meta.url), "1");';
async function notLoaded(manifest: string) {
  await assert.rejects(stat(join(dirname(manifest), "loaded")), { code: "ENOENT" });
}

async function installed(t: TestContext) {
  const { file, put, open, close } = await hostFixture(t);
  const project = file("jr.yaml");
  await put("jr.yaml", { plugins: { worker: source } });
  await put("host.json", {
    state: "state.json", log: "events.log", init: { plugins: { job: target } },
    catalog: { next: { ...target, version: "2.0.0" } },
  });

  async function release(version: string, fixture: string) {
    const url = version + ".mjs";
    await copyFile(new URL("../support/" + fixture, import.meta.url), file(url));
    const sha256 = hash("sha256", await readFile(file(url)));
    return { ...manifest, version, artifacts: { default: { [artifact]: { url, sha256 } } } };
  }

  async function install(data: unknown, command: "install" | "update" = "update") {
    await put(source, data);
    await manageProject(command, {}, project);
  }

  // 第一版保存原单后等待关停；第二版直接返回输入长度。两版各自在安装目录记录调用。
  const v1 = await release("1.0.0", "host-job.mjs");
  const v2 = await release("2.0.0", "service.mjs");
  await install(v1, "install");
  const { file: original, pin: originalPin } = await selectProject(project, "worker", source);
  assert.equal(originalPin?.version, "1.0.0");
  return { file, put, open, close, project, original, v1, v2, install };
}

async function plugins(host: Host) {
  const inspection = await host.manage("inspect", {});
  assert("plugins" in inspection);
  return inspection.plugins;
}

async function done(host: Host, id: string, version: string, result: unknown) {
  const view = await waitForReceipt(host, id);
  assert.partialDeepStrictEqual(view, { status: "done", items: [{ version, result }] });
}

test("安装版动作按公开 Schema 拒绝非法参数，不接单、不调用", async t => {
  const { open, original } = await installed(t);
  const host = await open();
  await assert.rejects(host.submit("bad", { run: { $job: 42 } }), { statusCode: 400, message: /job.*schema/ });
  await assert.rejects(host.query("bad"), { statusCode: 404 });
  await assert.rejects(calls(original), { code: "ENOENT" });
});

test("更新项目锁不替换托管绑定；首次激活先校验新安装件，修复后才切换", async t => {
  const { file, open, project, install, v2 } = await installed(t);
  const host = await open();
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
  const { registry } = await loadActions(project);
  assert.equal(await runAction("worker.run", "local", registry), 5);
  assert.equal(await calls(current), "local;");
  await activate();
  assert.deepEqual((await plugins(host)).filter(p => p.active), [
    { name: "job", version: "2.0.0", active: true, available: true },
  ]);
  await host.submit("new", { run: { $job: "hosted" } });
  await done(host, "new", "2.0.0", 6);
  assert.equal(await calls(current), "local;hosted;");
});

for (const damage of ["缺件", "同版换件"]) {
  test("旧实现" + damage + "时只挂起旧单，补齐原件后按原号接续", async t => {
    const { file, put, open, close, project, original, v1, v2, install } = await installed(t);
    const host = await open();
    await Promise.all([
      once(process, "jr-job-saved", { signal: AbortSignal.timeout(5000) }),
      host.submit("old", { run: { $job: "original" } }),
    ]);
    await install(v2);
    await host.manage("register", { name: "job", alias: "next" });
    await close();

    const oldModule = join(dirname(original), artifact);
    if (damage === "缺件") {
      await rename(oldModule, file("held"));
    } else {
      // 新安装本身摘要正确，仍须在 import 前被旧单的冻结摘要拦住。
      const replacement = markLoaded + " export default () => 0;";
      await put("changed.mjs", replacement);
      const changed = { url: "changed.mjs", sha256: hash("sha256", replacement) };
      process.env.JR_HOME = file("replacement-home");
      await manageProject("install", {}, project);
      await install({ ...v1, artifacts: { default: { [artifact]: changed } } });
    }

    const serviceHost = await open();
    const old = await serviceHost.query("old");
    assert.equal(old.status, "unconfirmed");
    assert.match("error" in old.items[0] ? old.items[0].error : "", /job@1\.0\.0/);
    const entries = await plugins(serviceHost);
    assert.deepEqual(entries.sort((a, b) => a.version.localeCompare(b.version)), [
      { name: "job", version: "1.0.0", active: false, available: false },
      { name: "job", version: "2.0.0", active: true, available: true },
    ]);
    await serviceHost.submit("new", { run: { $job: "new" } });
    await done(serviceHost, "new", "2.0.0", 3);
    await close();
    assert.equal(await calls(original), "start;");
    const current = await selectProject(project, "worker", source, "2.0.0");
    assert.equal(await calls(current.file), "new;");
    if (damage === "缺件") {
      await rename(file("held"), oldModule);
    } else {
      const other = await selectProject(project, "worker", source);
      assert.equal(other.pin?.version, "1.0.0");
      await notLoaded(other.file);
      process.env.JR_HOME = file("home");
      await install(v2);
    }

    // 使用方锁指向第二版，恢复旧单必须按原来源和精确版本找回第一版。
    const restored = await open();
    await done(restored, "old", "1.0.0", { id: "job-1", input: "original" });
    assert.equal(await calls(original), "start;resume:job-1;");
  });
}
