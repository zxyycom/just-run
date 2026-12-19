// node workflows/consumer.ts。只有测试夹具配置回环实例；独立命令不接触宿主实现。
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtempDisposable, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectService } from "../packages/runtime/service.ts";
import { createRuntime } from "../packages/runtime/runtime.ts";
import { configureInstance, connectInstance } from "../src/instances.ts";
import { object } from "../src/model.ts";
import { serve } from "../src/server.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-consumer-"));
const path = (name: string) => join(lab.path, name);
const home = process.env.JR_HOME = path("home");
const active = new Set<ReturnType<typeof fork>>();
const labels = new Map<number, string>();
let mode = "local";
function command(...args: string[]) {
  const child = fork(join(import.meta.dirname, "consumer-cli.ts"), args, {
    cwd: lab.path, silent: true, timeout: 15000, execArgv: [],
    env: { JR_HOME: home, SystemRoot: process.env.SystemRoot, NODE_V8_COVERAGE: path("coverage") },
  });
  active.add(child);
  labels.set(child.pid!, mode + ":" + args.join(" "));
  let stdout = "", stderr = "";
  child.stdout!.on("data", data => stdout += data);
  child.stderr!.setEncoding("utf8").on("data", data => stderr += data);
  const exit = once(child, "close").then(([code]) => {
    active.delete(child);
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  });
  return { child, exit };
}
async function ok(args: string[]) {
  const result = await command(...args).exit;
  assert.equal(result.code, 0, result.stderr);
  return result.stdout;
}

// 同一组参数，先在本地组合求值，再由部署把子动作交给共享实例。
const app = path("app");
await mkdir(app);
const manifest = {
  exports: { actions: { check: { module: "./check.mjs", slots: ["/via"] }, inspect: "./inspect.mjs" } },
};
await writeFile(join(app, "check.mjs"), "export default (input, ctx) => ctx.call(input.via);");
await writeFile(join(app, "inspect.mjs"), "export default input => 'local:' + input.text;");
const file = join(app, "jr.yaml");
await writeFile(file, JSON.stringify(manifest));
for (const [id, units] of [["first", 1], ["second", 1], ["extra", 0], ["over", 2]] as const) {
  await writeFile(path(id + ".json"), JSON.stringify({ id, text: "fixture", units }));
}
const args = ["app", "first.json"];
assert.match(await ok(["--help"]), /PROJECT REQUEST/);
assert.equal(JSON.parse(await ok(args)), "local:fixture");
mode = "shared";
await writeFile(file, JSON.stringify({ ...manifest, deployment: { inspect: { action: "probe" } } }));

const port = createServer();
port.listen(0, "127.0.0.1");
await once(port, "listening");
const address = port.address();
assert(address && typeof address === "object");
const listen = "127.0.0.1:" + address.port;
await port[Symbol.asyncDispose]();
const { config } = await configureInstance("default", listen, true, 100);
const hostDir = dirname(config);
await writeFile(config, JSON.stringify({
  listen, state: "jobs.json", log: "service.log", auth: { local: true }, autoStart: true, idleTimeoutMs: 100,
  init: { limits: { cpu: 1 }, plugins: { probe: "./probe.mjs" } },
}));
await writeFile(join(hostDir, "probe.mjs"), `
  import { existsSync, appendFileSync } from "node:fs";
  import { setTimeout as delay } from "node:timers/promises";
  export default async ({ id, text, units }, ctx) => {
    if (!units) return ctx.setUsage({ cpu: 1 }).ok;
    try {
      await ctx.requestUsage({ cpu: units }, { id: "claim-" + id });
    } catch (error) {
      appendFileSync(new URL("denied", import.meta.url), id + ":" + error.code + ";");
      throw error;
    }
    appendFileSync(new URL("sent", import.meta.url), id);
    while (!existsSync(new URL("release", import.meta.url))) await delay(10, undefined, { signal: ctx.signal });
    return "host:" + text;
  };`);
let now = 0;
let tick: (() => void) | undefined;
const clock = {
  now: () => now,
  schedule(_: number, wake: () => void) { tick = wake; return () => { tick = undefined; }; },
};
const host = await serve(config, { onDemand: true, clock });
let original: string;
try {
  const admin = await connectInstance("default", { connectOnly: true });
  async function watch(id: string, status: string) {
    const signal = AbortSignal.timeout(8000);
    for (;;) {
      const state = await admin.manage("inspect");
      assert(object(state) && Array.isArray(state.items));
      const row: unknown = state.items.find((item: unknown) => object(item) && object(item.request)
        && item.request.requestId === "claim-" + id && item.request.status === status);
      if (object(row) && typeof row.batchId === "string") {
        assert.deepEqual(state.usage, { cpu: 1 });
        return row.batchId;
      }
      await delay(10, undefined, { signal });
    }
  }
  const first = command(...args);
  original = await watch("first", "granted");
  const second = command("app", "second.json");
  const waiting = await watch("second", "pending");
  second.child.send("cancel");
  assert.deepEqual(await second.exit, { code: 1, stdout: "", stderr: "停止等待：second" });
  assert.equal(await watch("second", "pending"), waiting);
  assert.deepEqual(await admin.manage("cancel-usage", { id: "claim-second" }),
    { id: "claim-second", status: "cancelled" });
  assert.equal((await admin.wait(waiting, AbortSignal.timeout(5000))).status, "failed");
  assert.equal(JSON.parse(await ok(["app", "extra.json"])), false);
  const over = await command("app", "over.json").exit;
  assert.equal(over.code, 1);
  assert.match(over.stderr, /failed/);
  assert.equal(await readFile(join(hostDir, "denied"), "utf8"), "second:cancelled;over:exceeded;");
  await writeFile(join(hostDir, "release"), "");
  assert.deepEqual(await first.exit, { code: 0, stdout: '"host:fixture"', stderr: "" });
  assert.equal(await readFile(join(hostDir, "sent"), "utf8"), "first");
  assert(tick);
  now += 101;
  tick();
  await Promise.race([host.closed, delay(5000, null, { ref: false }).then(() => assert.fail("宿主未闲退"))]);
} finally {
  for (const child of active) child.kill();
  await Promise.allSettled([...active].map(child => once(child, "close")));
  await host.close();
}
const restored = await serve(config);
try {
  const client = await connectService({ instance: "default" });
  try {
    assert.notEqual(client.instance, host.instance);
    assert.partialDeepStrictEqual(await client.query(original), { status: "done", items: [{ result: "host:fixture" }] });
    assert.equal(await readFile(join(hostDir, "sent"), "utf8"), "first");
  } finally { await client.close(); }
} finally { await restored.close(); }

// 只有业务声明的同轮只读工作可合并；下一轮即使文本相同也要重新读取。
const release = Promise.withResolvers<void>();
const both = Promise.withResolvers<void>();
let keys = 0;
let reads = 0;
const cache = createRuntime({ plugins: {
  sample: {
    key(input) { if (++keys === 2) both.resolve(); return input; },
    async default() { const n = ++reads; await release.promise; return n; },
  },
} });
try {
  const first = cache.call("sample", 1);
  const second = cache.call("sample", 1);
  await Promise.race([both.promise, delay(5000, null, { ref: false }).then(() => assert.fail("两位读者未到齐"))]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  release.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 1]);
  assert.equal(await cache.call("sample", 1), 1);
  assert.equal(await cache.call("sample", 2), 2);
} finally { release.resolve(); await cache.close(); }

const reports = await readdir(path("coverage"));
assert.equal(reports.length, labels.size);
for (const name of reports) {
  const { result } = JSON.parse(await readFile(join(path("coverage"), name), "utf8"));
  function calls(file: string, fn: string) {
    const script = result.find((s: { url: string }) => s.url === file || s.url.endsWith("/" + file));
    return script?.functions.find((f: { functionName: string }) => f.functionName === fn)?.ranges[0].count ?? 0;
  }
  const label = labels.get(Number(name.split("-")[1]));
  assert(label);
  console.log(label, { runtimes: calls("src/runtime.ts", "createRuntime"),
    schedulers: calls("src/scheduler.ts", "createScheduler"), children: calls("node:child_process", "spawn") });
}
console.log("独立命令跨目录、双进程争用、退出与撤销、即时降级、超限、闲退查单和分轮复用通过。");
