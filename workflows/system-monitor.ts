// node workflows/system-monitor.ts：同一采样节奏下，对照托管进度和实例内存。仅使用临时宿主和父子进程通信。
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import { object, type Json } from "../src/model.ts";
import * as memory from "./support/monitor-memory.ts";

const reads = 2;
const options = { durationSeconds: 30, hostIntervalMs: 1000, gpu: false };

async function connect(read: () => Promise<Json>) {
  const child = fork(join(import.meta.dirname, "support/monitor-reader.mjs"), [String(reads)], {
    execArgv: [], timeout: 8000, env: { SystemRoot: process.env.SystemRoot }, stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const signal = AbortSignal.timeout(8000);
  const exited = new Promise<number | null>(resolve => child.once("close", resolve));
  const snapshots = [];
  try {
    assert.notEqual(child.pid, process.pid);
    for (let i = 0; i < reads; i++) {
      const [request] = await once(child, "message", { signal });
      assert.equal(request, "read");
      const snapshot = await read();
      assert(object(snapshot) && typeof snapshot.revision === "number" && object(snapshot.value));
      assert(typeof snapshot.value.atMs === "number");
      snapshots.push({ object: snapshot.object, revision: snapshot.revision, atMs: snapshot.value.atMs });
      child.send(snapshot);
    }
    assert.equal(await exited, 0);
    return snapshots;
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
  }
}

async function compare(mode: "watch" | "memory", root: string) {
  const config = join(root, mode + ".json");
  const module = join(import.meta.dirname, mode === "watch" ? "../plugins/system-monitor/actions.ts#watch" : "support/monitor-capture.ts");
  await writeFile(config, JSON.stringify({ state: mode + ".state", log: mode + ".log", init: { plugins: { sample: { module } } } }));
  const host = await openHost(config);
  const events: string[] = [];
  const unsubscribe = host.subscribe(event => events.push(event.kind));
  const signal = AbortSignal.timeout(15000);
  const item = async () => (await host.query("one")).items[0];
  async function current() {
    const { status, progress } = await item();
    assert.equal(status, "running");
    if (mode === "memory") return memory.revision;
    return object(progress) && typeof progress.hostSamples === "number" ? progress.hostSamples - 1 : -1;
  }
  async function after(previous: number) {
    while (await current() <= previous) await delay(25, undefined, { signal });
  }
  async function readProgress() {
    const { progress } = await item();
    assert(object(progress) && object(progress.latest) && typeof progress.hostSamples === "number");
    return { object: "one", revision: progress.hostSamples - 1, value: progress.latest.host };
  }
  try {
    await host.submit("one", { run: { $sample: options } });
    await after(-1);
    if (mode === "memory") await memory.verifyReader();
    const read = mode === "memory" ? memory.read : readProgress;
    const before = events.length;
    const first = await connect(read);
    const disconnected = await current();
    await after(disconnected);
    const second = await connect(read);
    const reports = events.slice(before).filter(kind => kind === "progress").length;
    const last = first.at(-1);
    assert(last);
    assert.equal(last.object, second[0].object);
    assert.ok(second[0].revision > disconnected && second[0].atMs > last.atMs);
    const batches = (await host.list(0, 10)).total;
    assert.equal(batches, 1);
    if (mode === "memory") assert.equal(reports, 0);
    else assert.ok(reports > 0);
    console.log({ mode, batches, reads: first.length + second.length, disconnected, reconnected: second[0].revision, reports });
    await host.control("one", "stop");
    while ((await item()).status !== "cancelled") await delay(25, undefined, { signal });
  } finally {
    unsubscribe();
    await host.close();
  }
}

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-monitor-ipc-"));
process.env.JR_HOME = lab.path;
try {
  await compare("watch", lab.path);
  await compare("memory", lab.path);
} finally {
  await memory.close();
}
