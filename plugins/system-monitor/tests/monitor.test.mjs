import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { syncBuiltinESMExports } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { createLifecycle } from "../../../packages/runtime/lifecycle.ts";
import { createRuntime } from "../../../packages/runtime/runtime.ts";
import { series } from "../actions.ts";
import { monitorBinding } from "../live.ts";
import { openProject } from "../../../packages/runtime/project.ts";
import { openHost } from "../../just-run/service/host/host.ts";
import { cpuBusy, parseGpu } from "../probes.ts";
import { chunkWriter, withStore } from "../store.ts";

test("缺测、实测零、异常输出和 CPU 计时重置分别处理", () => {
  const line = "0, GPU-12345678-1234-1234-1234-123456789abc, 0, 34, 1024, 24576, 31.5, [N/A], 52, 1500, 9500";
  const gpu = parseGpu(line);
  assert.ok(gpu);
  assert.equal(gpu.busyPct, 0);
  assert.equal(gpu.memoryBusyPct, 34);
  assert.equal(gpu.powerW, 31.5);
  assert.equal(gpu.powerLimitW, null);
  assert.equal(parseGpu(line.replace("1024", "65536")), null);
  assert.equal(parseGpu(line.replace("1024", "0x10")), null);
  assert.equal(parseGpu("driver unavailable"), null);
  const start = { count: 2, total: 200, idle: 100 };
  assert.equal(cpuBusy(start, { count: 2, total: 400, idle: 150 }), 75);
  assert.equal(cpuBusy(start, { count: 2, total: 10, idle: 2 }), null);
});

test("使用方用只读槽位接短序列，换来源后能重放，超长请求在执行前失败", { timeout: 6000 }, async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-monitor-consumer-"));
  const project = join(lab.path, "jr.yaml");
  await writeFile(project, JSON.stringify({ plugins: {
    machine: resolve(import.meta.dirname, "../jr.yaml"),
    summarize: { module: resolve(import.meta.dirname, "fixtures/summary.mjs"), readOnly: true, slots: ["/source"] },
  } }));
  const jr = await openProject(project);
  try {
    const summarize = source => jr.call("summarize", { source });
    const measured = await summarize({ "$machine.systemSeries": { durationSeconds: 1, gpu: false } });
    assert.equal(measured.gpuStatus, "disabled");
    assert.equal(measured.devices, 0);
    assert.equal(measured.free.length, 1);
    assert.ok(Number.isInteger(measured.free[0]) && measured.free[0] >= 0);
    const replay = await summarize({ host: [{ freeBytes: 0 }], gpuStatus: "missing", gpu: [] });
    assert.deepEqual(replay, { free: [0], gpuStatus: "missing", devices: 0 });
    await assert.rejects(summarize({ "$machine.systemSeries": { durationSeconds: 61 } }), /systemSeries.*durationSeconds.*60/);
  } finally {
    await jr.close();
  }
});

const reading = "0, GPU-12345678, 0, 4, 20, 1024, 12, 90, 32, 100, 200";

function replaceGpu(t, launch) {
  const stub = t.mock.method(childProcess, "spawn", (file, args, options) => {
    assert.equal(file, "nvidia-smi");
    return launch(options);
  });
  syncBuiltinESMExports();
  t.after(() => {
    stub.mock.restore();
    t.mock.timers.reset();
    syncBuiltinESMExports();
  });
}

// 控制探针的输出和时间，仍经 readline、进程事件、采集循环和公开结果判断。
async function capture(t, seconds, gpu = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const children = [];
  replaceGpu(t, () => {
    const child = new EventEmitter();
    child.pid = children.length + 1;
    child.exitCode = child.signalCode = null;
    child.stdout = new PassThrough();
    child.kill = () => {
      child.signalCode = "SIGKILL";
      child.emit("close", null);
    };
    children.push(child);
    return child;
  });
  const result = series({ durationSeconds: seconds, hostIntervalMs: 1000, gpu }, { signal: new AbortController().signal });
  await settle();
  return { children, result, async tick(ms) { t.mock.timers.tick(ms); await settle(); } };
}

test("工具缺失时只保留主机采样，停止重试", async t => {
  const { children, result, tick } = await capture(t, 2);
  const [child] = children;
  child.emit("error", Object.assign(new Error(), { code: "ENOENT" }));
  child.emit("close", -1);
  await tick(1000);
  await tick(1000);
  const report = await result;
  assert.equal(report.gpuStatus, "missing");
  assert.equal(report.health.quality, "unavailable");
  assert.equal(report.health.maxGpuGapMs, null);
  assert.equal(report.health.lastGpuFault, "missing");
  assert.equal(report.health.gpuRestarts, 0);
  assert.equal(report.gpuSamples, 0);
  assert.equal(report.hostSamples, 2);
});

test("GPU 提前退出退避重启，恢复后保留故障与缺口", async t => {
  const { children, result, tick } = await capture(t, 4);
  children[0].stdout.write(reading + "\n");
  children[0].emit("close", 1);
  await settle();
  await tick(1000);
  children[1].stdout.write(reading + "\n");
  children[1].emit("close", 1);
  await settle();
  await tick(1000);
  assert.equal(children.length, 2);
  await tick(1000);
  children[2].stdout.write(reading + "\n");
  await tick(1000);
  const report = await result;
  assert.equal(report.gpuStatus, "ok");
  assert.equal(report.gpu.length, 3);
  assert.equal(report.health.quality, "partial");
  assert.equal(report.health.gpuRestarts, 2);
  assert.equal(report.health.lastGpuFault, "failed");
  assert.equal(report.health.maxGpuGapMs, 2000);
  assert.ok(report.state.some(row => row.gpuStatus === "failed"));
  assert.deepEqual(report.state.at(-1).health, report.health);
});

test("停滞恢复后的最长缺口覆盖启动至首行", async t => {
  const { children, result, tick } = await capture(t, 7);
  for (let second = 1; second <= 5; second++) await tick(1000);
  assert.ok(children[0].signalCode);
  await tick(1000);
  children[1].stdout.write(reading + "\n");
  await tick(1000);
  const report = await result;
  assert.equal(report.gpuStatus, "ok");
  assert.equal(report.health.lastGpuFault, "stalled");
  assert.equal(report.health.quality, "partial");
  assert.equal(report.health.maxGpuGapMs, 6000);
  assert.equal(report.missedHostTicks, 0);
});

test("延迟越过结束时刻，漏采数覆盖尾段，结束时刻本身不计", async t => {
  const { result, tick } = await capture(t, 3, false);
  await tick(3500);
  const report = await result;
  assert.equal(report.hostSamples, 1);
  assert.equal(report.missedHostTicks, 2);
  assert.equal(report.health.quality, "partial");
  assert.equal(report.state.at(-1).missedHostTicks, 2);
});

test("突发设备数据后仍能定位故障，丢行计数与实际输出相符", async t => {
  const { children, result, tick } = await capture(t, 1);
  children[0].stdout.write((reading + "\n").repeat(270) + "invalid\n");
  await tick(1000);
  const report = await result;
  assert.equal(report.health.quality, "partial");
  assert.equal(report.health.lastGpuFault, "invalid");
  assert.ok(report.dropped > 0 && report.gpu.length > 0 && report.gpu.length <= 256);
  assert.ok(report.health.peakQueued <= 256);
  assert.equal(report.gpu.length + report.dropped, 270);
  assert.equal(report.health.droppedStates, 0);
  assert.ok(report.state.some(row => row.gpuStatus === "invalid"));
});

test("同一环境的两个使用方复用设备进程与 CPU 窗口，独立释放，关闭后进程退出", { timeout: 8000 }, async t => {
  const devices = [];
  const spawn = childProcess.spawn;
  replaceGpu(t, options => {
    const child = spawn(process.execPath, [resolve(import.meta.dirname, "fixtures/gpu.mjs"), reading], options);
    devices.push(child);
    return child;
  });
  t.after(() => {
    for (const child of devices) if (child.exitCode === null && !child.signalCode) child.kill();
  });
  const app = createLifecycle({ machine: monitorBinding() });
  t.after(() => app.close());
  async function view(holder) {
    const lease = await app.acquire("machine", { holder });
    const jr = createRuntime({ plugins: { now: { readOnly: true, default: lease.value.action } } });
    lease.defer(() => jr.close());
    return { read: (input = {}) => jr.call("now", input), release: lease.release };
  }
  const [left, right] = await Promise.all([view("first"), view("second")]);
  assert.equal((await left.read()).host.cpuBusyPct, null);
  const limit = AbortSignal.timeout(4000);
  let first;
  do {
    await delay(25, undefined, { signal: limit });
    first = await right.read();
  } while (first.gpu.status === "starting" || first.host.windowMs === null);
  assert.equal(first.gpu.status, "ok");
  assert.equal(first.gpu.devices[0].busyPct, 0);
  assert.ok(first.host.windowMs >= 200);
  assert.deepEqual((await left.read({ gpu: false })).gpu.devices, []);
  await left.release();
  const second = await right.read();
  assert.deepEqual(second.gpu, first.gpu);
  assert.equal(devices.length, 1);
  assert.equal(devices[0].signalCode, null);
  await right.release();
  await app.close();
  assert.ok(devices[0].exitCode !== null || devices[0].signalCode !== null);
});

async function records(dir, file) {
  return gunzipSync(await readFile(join(dir, file))).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
}

test("按时间和原文大小独立封块，容量不足保留原块", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-block-"));
  const session = randomUUID();
  const writer = chunkWriter(lab.path, session, 1024 * 1024);
  await writer.append("host", 100, 0, { freeBytes: 0 });
  for (const t of [300000, 300500]) await writer.append("state", t + 100, t, { data: "a".repeat(33000) });
  await writer.flush();
  const files = (await readdir(lab.path)).sort();
  assert.equal(files.length, 3);
  for (const [i, file] of files.entries()) {
    const rows = await records(lab.path, file);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].seq, i);
    assert.equal(rows[0].session, session);
  }
  const full = chunkWriter(lab.path, randomUUID(), 1);
  await full.append("host", 200, 0, {});
  await assert.rejects(full.flush(), /容量上限/);
  assert.deepEqual((await readdir(lab.path)).sort(), files);
});

test("托管记录与快照共存，拒绝第二个写者，停止后封存尾块并解锁", { timeout: 15000 }, async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-monitor-host-"));
  const root = join(lab.path, "metrics");
  const config = join(lab.path, "service.json");
  const project = resolve(import.meta.dirname, "../jr.yaml");
  for (const [name, value] of Object.entries({ JR_HOME: lab.path, JR_SYSTEM_MONITOR_ROOT: root })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  await writeFile(config, JSON.stringify({ state: "jobs.json", log: "host.log", init: { plugins: {} } }));
  const host = await openHost(config);
  async function until(id, done) {
    const signal = AbortSignal.timeout(4000);
    for (;;) {
      const item = (await host.query(id)).items[0];
      if (done(item)) return item;
      assert.notEqual(item.status, "failed", item.error);
      await delay(30, undefined, { signal });
    }
  }
  try {
    const { preview } = await host.manage("preview-attach", { project });
    assert.deepEqual(preview.actions.map(a => a.name ?? a), ["systemSnapshot"]);
    const target = { project, entry: "monitor" };
    const plan = await host.manage("preview-attach", target);
    await host.manage("attach", { ...target, revision: plan.preview.revision });
    const request = { run: { $systemRecord: { durationSeconds: 30, gpu: false, live: true, hostIntervalMs: 1000 } } };
    await host.submit("watch", request);
    const running = await until("watch", item => item.status === "running" && item.progress);
    const initial = running.progress.latest.host;
    assert.equal(running.progress.health.quality, "complete");
    const refreshed = await until("watch", item => item.progress?.hostSamples > running.progress.hostSamples);
    assert.ok(refreshed.progress.latest.host.atMs > initial.atMs);
    assert.ok(refreshed.progress.latest.host.windowMs > 0);
    assert.equal(refreshed.progress.latest.gpu.status, "disabled");
    assert.equal((await host.list(0, 10)).total, 1);
    await host.submit("read", { run: { $systemSnapshot: { gpu: false } } });
    const snap = await until("read", item => item.status === "done");
    assert.equal(snap.result.gpu.status, "disabled");
    await host.submit("busy", request);
    await until("busy", item => item.status === "failed");
    await assert.rejects(withStore(async () => assert.fail("第二个写者不应获取目录")), /已占用/);
    assert.equal((await host.query("watch")).items[0].status, "running");
    await host.control("watch", "stop");
    await until("watch", item => item.status === "cancelled");
    const files = await readdir(root);
    assert.equal(files.length, 1);
    const rows = await records(root, files[0]);
    assert.ok(rows.every((row, seq) => row.seq === seq && row.session === running.progress.session));
    assert.ok(rows.some(row => row.stream === "host" && row.atMs === refreshed.progress.latest.host.atMs
      && row.values.freeBytes === refreshed.progress.latest.host.freeBytes));
    assert.equal(rows.at(-1).values.event, "cancelled");
    assert.equal(rows.at(-1).values.missedHostTicks, 0);
    assert.equal(rows.at(-1).values.health.quality, "complete");
    await host.submit("next", { run: { $systemRecord: { durationSeconds: 1, gpu: false } } });
    const next = await until("next", item => item.status === "done");
    assert.notEqual(next.result.session, running.progress.session);
    assert.equal(next.result.chunks, 1);
    assert.equal(next.result.health.quality, "complete");
    assert.equal(next.result.health.maxGpuGapMs, null);
    assert.equal(next.result.health.gpuRestarts, 0);
    assert.equal(next.result.compressedBytes, (await readFile(join(root, next.result.session + "-00000000.jsonl.gz"))).length);
    assert.equal((await readdir(root)).length, 2);
  } finally {
    await host.close();
  }
});
