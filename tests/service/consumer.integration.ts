// node tests/service/consumer.integration.ts。只有测试夹具配置回环实例；独立命令不接触宿主实现。
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectService } from "../../packages/runtime/service.ts";
import { configureInstance, connectInstance } from "../../plugins/just-run/service/instances.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { serve } from "../../plugins/just-run/service/server.ts";
import { loopback } from "../support/loopback.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-consumer-"));
const path = (name: string) => join(lab.path, name);
const home = process.env.JR_HOME = path("home");
const active = new Map<ReturnType<typeof fork>, Promise<number | null>>();
function command(...args: string[]) {
  const child = fork(join(import.meta.dirname, "consumer-cli.ts"), args, {
    cwd: lab.path, silent: true, timeout: 15000, execArgv: [],
    env: { JR_HOME: home, SystemRoot: process.env.SystemRoot },
  });
  let stdout = "", stderr = "";
  child.stdout!.setEncoding("utf8").on("data", data => stdout += data);
  child.stderr!.setEncoding("utf8").on("data", data => stderr += data);
  child.once("error", error => { stderr += error.message; });
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  active.set(child, closed);
  const exit = closed.then(code => {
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
await writeFile(file, JSON.stringify({ ...manifest, deployment: { inspect: { action: "probe" } } }));

const listen = await loopback();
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
  assert.equal(over.stdout, "");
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
  for (const child of active.keys()) child.kill();
  await Promise.allSettled(active.values());
  await host.close();
  await host.closed;
}
const restored = await serve(config);
try {
  const client = await connectService({ instance: "default" });
  try {
    assert.notEqual(client.instance, host.instance);
    assert.partialDeepStrictEqual(await client.query(original), { status: "done", items: [{ result: "host:fixture" }] });
    assert.equal(await readFile(join(hostDir, "sent"), "utf8"), "first");
  } finally { await client.close(); }
} finally {
  await restored.close();
  await restored.closed;
}

console.log("独立命令跨目录、双进程争用、退出与撤销、即时降级、超限和闲退查单通过。");
