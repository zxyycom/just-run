import assert from "node:assert/strict";
import { cp, rename, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, isAbsolute, relative } from "node:path";
import { test } from "node:test";
import { object, type Json } from "../../plugins/contracts/model.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { measureRuns, withWorkspace } from "../../plugins/extensions/development-probes/index.ts";
import { runScenario } from "../../plugins/extensions/development-probes/process.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { buildAuthor } from "../../plugins/build/author.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { listen } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("场景只带入指定参数和隔离环境，返回输出时工作区已回收", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("sample.mjs", `
    import { homedir, tmpdir } from "node:os";
    import { realpathSync } from "node:fs";
    import { dirname } from "node:path";
    import assert from "node:assert/strict";
    const cwd = process.cwd();
    for (const path of [homedir(), tmpdir(), process.env.JR_HOME]) assert.equal(realpathSync(dirname(path)), realpathSync(cwd));
    assert.equal(process.env.JR_INVOKED_AS, undefined);
    console.log(JSON.stringify([cwd, process.argv.slice(2)]));
    console.error("diagnostic");
  `);
  const previous = process.env.JR_INVOKED_AS;
  process.env.JR_INVOKED_AS = "parent";
  t.after(() => {
    if (previous === undefined) delete process.env.JR_INVOKED_AS;
    else process.env.JR_INVOKED_AS = previous;
  });
  const args = ["--input", "独立 参数"];
  const { stdout, stderr } = await runScenario(file, args);
  const output: unknown = JSON.parse(stdout);
  assert(Array.isArray(output) && typeof output[0] === "string");
  const [cwd, received] = output;
  assert.deepEqual(received, args);
  assert.match(stderr, /diagnostic/);
  await assert.rejects(stat(cwd), { code: "ENOENT" });
});

test("取消运行中的场景，清理工作区后再传递取消原因", { timeout: 10_000 }, async t => {
  const { put } = await projectWorkspace(t);
  const controller = new AbortController();
  const reason = new Error("stop scenario");
  // 子进程主动报告工作目录，避免按固定延时猜测启动时刻。
  let directory = "";
  await using server = createServer(socket => {
    socket.setEncoding("utf8");
    socket.on("data", chunk => { directory += chunk; });
    socket.on("end", () => controller.abort(reason));
  });
  const address = await listen(server);
  const file = await put("waiting.mjs", `
    import { connect } from "node:net";
    connect(Number(process.argv[2]), "127.0.0.1").end(process.cwd());
    setTimeout(() => process.exit(1), 15_000);
  `);
  await assert.rejects(runScenario(file, [address.split(":")[1]], controller.signal), error => error === reason);
  assert(isAbsolute(directory));
  await assert.rejects(stat(directory), { code: "ENOENT" });
});

test("安装作者目录需要构建运行时，构建失败不写入声明或锁", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("source/jr.yaml", { name: "sample", version: "1.0.0" });
  const target = file("source");
  await assert.rejects(manageDependencies("install", { target }), /需要带构建运行时/);
  const failure = new Error("author build failed");
  await assert.rejects(manageDependencies("use", { target }, { async buildAuthor() { throw failure; } }),
    { cause: failure, message: /内置构建或发布失败.*author build failed/ });
  await assert.rejects(stat(file("home/jr.yaml")), { code: "ENOENT" });
  await assert.rejects(stat(file("home/jr.lock")), { code: "ENOENT" });
});

test("移走源码后，另一个项目仍能调用安装的 probes", async t => {
  const { file, put } = await projectWorkspace(t);
  const source = file("source");
  await cp(new URL("../../plugins/extensions/development-probes", import.meta.url), source, { recursive: true });
  const installed = await manageDependencies("install", { target: source }, { buildAuthor });
  assert("manifests" in installed);
  await rename(source, file("offline"));
  const app = await put("app/jr.yaml", { plugins: { probes: installed.manifests[0] } });
  const { registry } = await loadActions(app);

  await t.test("measure 按位置传 index，第二个目标失败后不调用第三项", async () => {
    const calls: Json[] = [];
    function fail(value: Json) {
      calls.push(value);
      throw new Error("probe failed");
    }
    registry.set("sample", { version: "1", plugin: { default: value => calls.push(value) } });
    registry.set("fail", { version: "1", plugin: { default: fail } });
    const measure = (runs: Json[]) => runAction("probes.measure", { runs }, registry);
    assert.partialDeepStrictEqual(await measure([{ $sample: {} }, { $sample: {} }]), { iterations: 2 });
    assert.deepEqual(calls, [{ index: 0 }, { index: 1 }]);
    calls.length = 0;
    await assert.rejects(measure([{ $sample: {} }, { $fail: {} }, { $sample: {} }]), /probe failed/);
    assert.deepEqual(calls, [{ index: 0 }, { index: 1 }]);
    await assert.rejects(measure([]), /runs/);
  });

  await t.test("workspace 传入独立环境，成功和失败后都先回收再返回", async () => {
    const directories: string[] = [];
    async function inspect(value: Json) {
      assert(object(value) && typeof value.directory === "string" && object(value.env));
      const { directory, env } = value;
      directories.push(directory);
      const { HOME, TMPDIR, JR_HOME } = env;
      assert(typeof HOME === "string" && typeof TMPDIR === "string" && typeof JR_HOME === "string");
      assert.deepEqual(env, { HOME, USERPROFILE: HOME, TMPDIR, TEMP: TMPDIR, TMP: TMPDIR, JR_HOME });
      for (const path of [HOME, TMPDIR, JR_HOME]) assert.equal(dirname(path), directory);
      assert((await stat(HOME)).isDirectory() && (await stat(TMPDIR)).isDirectory());
      await assert.rejects(stat(JR_HOME), { code: "ENOENT" });
      if (directories.length === 2) throw new Error("workspace failed");
      return "ready";
    }
    registry.set("inspect", { version: "1", plugin: { default: inspect } });
    const run = () => runAction("probes.workspace", { run: { $inspect: {} } }, registry);
    assert.equal(await run(), "ready");
    await assert.rejects(stat(directories[0]), { code: "ENOENT" });
    await assert.rejects(run(), /workspace failed/);
    assert.equal(directories.length, 2);
    assert.notEqual(directories[0], directories[1]);
    await assert.rejects(stat(directories[1]), { code: "ENOENT" });
  });
});

test("measureRuns 只累计各次异步操作的耗时，不返回业务数据", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const elapsed = [3, 1, 8];
  const result = await measureRuns(3, async ({ index }) => {
    await Promise.resolve();
    now += elapsed[index];
    return "private";
  });
  assert.deepEqual(result, { iterations: 3, totalMs: 12, minMs: 1, maxMs: 8, meanMs: 4 });
  for (const invalid of [0, 1.5]) {
    await assert.rejects(measureRuns(invalid, async () => {}), /iterations/);
  }
});

test("相对临时路径也交付绝对路径，清理不使用回调可改写的字段", async t => {
  const { path, put } = await projectWorkspace(t);
  const marker = await put("keep", "consumer");
  const base = relative(process.cwd(), path);
  for (const key of ["TMPDIR", "TEMP"]) {
    const previous = process.env[key];
    process.env[key] = base;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let created = "";
  await withWorkspace(async workspace => {
    created = workspace.directory;
    assert(isAbsolute(created));
    workspace.directory = path;
  });
  await assert.rejects(stat(created), { code: "ENOENT" });
  assert((await stat(marker)).isFile());
});
