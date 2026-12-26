import assert from "node:assert/strict";
import { cp, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { object, type Json } from "../../plugins/contracts/model.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { measureRuns, withWorkspace } from "../../plugins/extensions/development-probes/index.ts";
import { runScenario } from "../../plugins/extensions/development-probes/process.ts";
import { expand } from "../../plugins/dsl/request.ts";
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
  const [cwd, received] = JSON.parse(stdout);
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

test("独立构建的 probes 交给另一个 JR 项目调用", async t => {
  const { file, put } = await projectWorkspace(t);
  const source = file("source");
  await cp(resolve(import.meta.dirname, "../../plugins/extensions/development-probes"), source, { recursive: true });
  await assert.rejects(manageDependencies("install", { target: source }), /需要带构建运行时/);
  const failure = new Error("author build failed");
  await assert.rejects(manageDependencies("use", { target: source }, { async buildAuthor() { throw failure; } }),
    { cause: failure, message: /内置构建或发布失败.*author build failed/ });
  await assert.rejects(stat(file("home/jr.yaml")), { code: "ENOENT" });
  await assert.rejects(stat(file("home/jr.lock")), { code: "ENOENT" });
  const installed = await manageDependencies("install", { target: source }, { buildAuthor });
  assert("manifests" in installed);
  await rename(source, file("offline"));
  const app = await put("app/jr.yaml", { plugins: { probes: installed.manifests[0] } });
  const { registry } = await loadActions(app);

  async function call(action: string, input: Json, callback: (value: Json) => unknown) {
    const bindings = new Map(registry);
    bindings.set("probe", { version: "1", plugin: { default: callback } });
    const request = expand({ run: { [action]: input } }, bindings);
    const [row] = await createRuntime(bindings).run(request, crypto.randomUUID());
    return row.result;
  }

  await t.test("measure 按位置传 index，失败后跳过后续位置", async () => {
    const measure = (length: number, callback: (value: Json) => unknown) => {
      const runs = Array.from({ length }, () => ({ $probe: {} }));
      return call("$probes.measure", { runs }, callback);
    };
    const calls: Json[] = [];
    const result = await measure(2, value => calls.push(value));
    assert(object(result));
    assert.equal(result.iterations, 2);
    assert.deepEqual(calls, [{ index: 0 }, { index: 1 }]);

    const failed: Json[] = [];
    await assert.rejects(measure(3, value => {
      failed.push(value);
      if (failed.length === 2) throw new Error("probe failed");
      return null;
    }), /probe failed/);
    assert.deepEqual(failed, [{ index: 0 }, { index: 1 }]);
    await assert.rejects(measure(0, () => 0), /runs/);
  });

  await t.test("workspace 在成功和失败后都清理，保留使用方的目录", async () => {
    const directories: string[] = [];
    const run = () => call("$probes.workspace", { run: { $probe: {} } }, async value => {
      assert(object(value) && typeof value.directory === "string" && object(value.env));
      const { directory, env } = value;
      assert(typeof env.HOME === "string" && typeof env.TMPDIR === "string" && typeof env.JR_HOME === "string");
      directories.push(directory);
      assert((await stat(directory)).isDirectory());
      assert.equal(dirname(env.HOME), directory);
      assert.equal(dirname(env.TMPDIR), directory);
      assert.equal(dirname(env.JR_HOME), directory);
      assert.equal(env.USERPROFILE, env.HOME);
      assert.equal(env.TEMP, env.TMPDIR);
      assert.equal(env.TMP, env.TMPDIR);
      await assert.rejects(stat(env.JR_HOME), { code: "ENOENT" });
      await writeFile(join(env.HOME, "file"), "home");
      await writeFile(join(env.TMPDIR, "file"), "temp");
      if (directories.length === 2) throw new Error("workspace failed");
      return { ok: true };
    });

    assert.deepEqual(await run(), { ok: true });
    await assert.rejects(stat(directories[0]), { code: "ENOENT" });
    await assert.rejects(run(), /workspace failed/);
    assert.notEqual(directories[0], directories[1]);
    await assert.rejects(stat(directories[1]), { code: "ENOENT" });
    assert((await stat(app)).isFile());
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
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR";
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  process.env[key] = base;
  let created = "";
  await withWorkspace(async workspace => {
    created = workspace.directory;
    assert(isAbsolute(created));
    workspace.directory = path;
  });
  await assert.rejects(stat(created), { code: "ENOENT" });
  assert((await stat(marker)).isFile());
});
