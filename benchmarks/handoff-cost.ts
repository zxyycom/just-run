// node benchmarks/handoff-cost.ts [--cost]；只访问临时宿主和合成数据。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { localRuntime } from "../packages/runtime/local.ts";
import { connectService } from "../packages/runtime/service.ts";
import { json } from "../plugins/just-run/terminal.ts";
import { connect, jobPending } from "../plugins/just-run/service/client.ts";
import { loadBinding } from "../plugins/project/config.ts";
import { object } from "../packages/runtime/core/model.ts";
import { nativePlugin } from "../plugins/native-process/binding.ts";
import { loadProject } from "../plugins/project/loader.ts";
import { serve } from "../plugins/just-run/service/server.ts";
import { measure, timing } from "./support/handoff-measure.ts";
import { loopback } from "../tests/support/loopback.ts";

const { values: { cost } } = parseArgs({ options: { cost: { type: "boolean" } } });
await using dir = await mkdtempDisposable(join(tmpdir(), "jr-handoff-"));
const config = join(dir.path, "service.json");
const probe = join(import.meta.dirname, "support/handoff-probe.mjs");
process.env.JR_HOME = join(dir.path, "home");
process.env.JR_HANDOFF_LOG = join(dir.path, "calls");
const tokenEnv = "JR_HANDOFF_TOKEN";
process.env[tokenEnv] = randomUUID();

const listen = await loopback();
await writeFile(config, JSON.stringify({
  listen, state: "state.json", auth: { adminTokenEnv: tokenEnv },
  init: { limits: { gate: 1 }, plugins: {
    hosted: probe, bulk: probe + "#payload", held: { module: probe + "#payload", uses: { gate: 1 } },
  } },
}));

const server = await serve(config);
try {
  const remote = await connectService({ connect: listen, tokenEnv });
  await using connection = { [Symbol.asyncDispose]: remote.close };
  assert.equal(remote.instance, server.instance);
  const tools = join(import.meta.dirname, "../examples/video-size/tools/jr.yaml");
  const { registry } = await loadProject(tools, { target: "check" });
  registry.set("local", await loadBinding(config, "local", probe));
  registry.set("external", { version: "1", plugin: nativePlugin(config, {
    native: process.execPath, args: [probe, "native"],
  }) });
  let submitted = 0;
  registry.set("hosted", { version: "1", plugin: {
    default: (input, ctx) => remote.call("hosted", input, { id: "probe-" + ++submitted, signal: ctx.signal }),
  } });
  const jr = localRuntime({ registry });
  await using runtime = { [Symbol.asyncDispose]: jr.close };
  const expected = [];
  for (const name of ["local", "external", "hosted"]) {
    const check = (width: string) => jr.call("check", {
      source: { ["$" + name]: [width] }, minWidth: 1920,
    }, { signal: AbortSignal.timeout(8000) });
    assert.deepEqual(await check("1920"), { width: 1920, meetsMinimum: true }, name);
    assert.deepEqual(await check("1280"), { width: 1280, meetsMinimum: false }, name);
    await assert.rejects(check("0"), { status: "failed", message: /无法取得视频宽度/ });
    for (const width of ["1920", "1280", "0"]) expected.push([name, [width]]);
  }
  if (cost) {
    const client = await connect({ connect: listen, tokenEnv });
    assert.equal(client.health.instance, server.instance);
    await measureReceipts(client);
  }
  const calls: unknown[] = (await readFile(process.env.JR_HANDOFF_LOG, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls, expected);
  console.log(cost ? JSON.stringify({ check: "passed", providerCalls: calls })
    : "示例 check：本地、原生命令、回环托管各执行 3 次，实参、等宽、低于下限及无效宽度通过");
} finally {
  await server.close();
}

if (cost) await measure(probe);

async function measureReceipts(client: Awaited<ReturnType<typeof connect>>) {
  // 只查已完成的同一单。终端再解析是本地额外开销，不再提交动作。
  const http = [], text = [];
  for (let i = 0; i < 6; i++) {
    const start = performance.now();
    const receipt = await client.query("probe-1");
    const received = performance.now();
    const decoded: unknown = JSON.parse(json(receipt).stdout);
    const end = performance.now();
    assert.equal(receipt.status, "done");
    assert.deepEqual(decoded, receipt);
    if (i) { http.push(received - start); text.push(end - received); }
  }
  console.log(JSON.stringify({ warmup: 1, completedQuery: timing(http), extraTerminalRoundTrip: timing(text) }));

  // 按额度而非计时器卡住第二项。现有 v1 返回完整 JSON；仅状态为体积推算，不是已上线的接口。
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  for (const size of [109, 107781]) {
    const id = "batch-" + String(size).padStart(6, "0");
    await client.manage("pause-limit", { name: "gate" });
    await client.submit(id, { tasks: [
      { id: "first", run: { $bulk: size } }, { id: "last", run: { $held: 1 } },
    ] });
    const signal = AbortSignal.timeout(8000);
    const first = { id: "first", status: "done", result: "x".repeat(size) };
    // 不计首项尚未完成时的准备查询，也不把轮询间隔计入传输。
    for (;;) {
      const { items } = await client.query(id, signal);
      assert(Array.isArray(items) && object(items[0]));
      if (!jobPending(items[0].status)) break;
      await delay(5, undefined, { signal });
    }
    let full = 0, projected = 0;
    const samples = [];
    for (let polls = 1; polls <= 4; polls++) {
      const receipt = await client.query(id, signal);
      assert.equal(receipt.items.length, 2);
      assert.partialDeepStrictEqual(receipt, { id, status: "queued", items: [first, { id: "last", status: "queued" }] });
      full += bytes(receipt);
      projected += bytes({ id, status: receipt.status });
      if (polls === 1 || polls === 4) samples.push({ polls, full, projected });
    }
    await client.manage("resume-limit", { name: "gate" });
    // 只对照相同轮数的受控窗口 + 一次完整终态，不含放行到结算间不确定的查询。
    const done = await client.wait(id, signal);
    assert.equal(done.items.length, 2);
    assert.partialDeepStrictEqual(done, { id, status: "done", items: [first, { id: "last", status: "done", result: "x" }] });
    const finalBytes = bytes(done);
    for (const sample of samples) console.log(JSON.stringify({
      size, polls: sample.polls, repeatedResultBytes: size * sample.polls, finalBytes,
      fullJsonBytes: sample.full + finalBytes, projectedStatusThenFullBytes: sample.projected + finalBytes,
    }));
  }
}
