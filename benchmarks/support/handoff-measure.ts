import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { deserialize, serialize } from "node:v8";
import { Worker } from "node:worker_threads";
import { object } from "../../packages/runtime/core/model.ts";
import { sum } from "./handoff-worker.ts";

const report = (row: object) => console.log(JSON.stringify(row));
const round = (ms: number) => Number(ms.toFixed(5));
// 只按计时段换算串行吞吐，不含造样、预热、进程回收等准备与收尾。
export function timing(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  const n = sorted.length;
  return {
    n, p50Ms: round((sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2), p95Ms: round(sorted[Math.ceil(n * .95) - 1]),
    rangeMs: [round(sorted[0]), round(sorted[n - 1])], perSecond: Math.round(1000 * n / samples.reduce((a, b) => a + b)),
  };
}

// 启动到 ready、请求写完、读到整行（含业务）、解码、验收。不把进程退出时间摊入调用。
async function program(probe: string, mode: "noop" | "check", reuse: boolean) {
  const input = JSON.stringify({ source: ["1920"], minWidth: 1920 }) + "\n";
  const expected = { width: 1920, meetsMinimum: true };
  const startup = [], write = [], read = [], decode = [], check = [], total = [], rss = [];
  const runs = 7, perProcess = reuse ? runs : 1;
  let calls = 0, probes = 0;
  for (let i = 0; i < runs; i += perProcess) {
    const start = performance.now();
    const child = spawn(process.execPath, [probe, mode], {
      windowsHide: true, timeout: 8000, stdio: ["pipe", "pipe", "inherit"],
    });
    const closed = new Promise<number | null>(resolve => child.once("close", resolve));
    let failure: Error | undefined;
    child.on("error", error => { failure = error; });
    child.stdin.on("error", error => { failure = error; });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function line() {
      const next = await lines.next();
      if (failure) throw failure;
      assert(!next.done, mode + "：子进程回包中断");
      return next.value;
    }
    try {
      const ready: unknown = JSON.parse(await line());
      startup.push(performance.now() - start);
      assert(object(ready) && ready.ready === true && typeof ready.rss === "number" && ready.rss > 0);
      rss.push(ready.rss);
      for (let j = 0; j < perProcess; j++) {
        const begin = performance.now();
        await new Promise<void>((resolve, reject) => child.stdin.write(input, e => e ? reject(e) : resolve()));
        const written = performance.now();
        const result = await line();
        const received = performance.now();
        const value: unknown = JSON.parse(result);
        const parsed = performance.now();
        assert.deepEqual(value, expected);
        const end = performance.now();
        if (i + j === 0) continue; // 各路径第一次作为预热，启动和调用计数仍包含它。
        write.push(written - begin);
        read.push(received - written);
        decode.push(parsed - received);
        check.push(end - parsed);
        total.push(end - (reuse ? begin : start));
      }
      child.stdin.end();
      const final: unknown = JSON.parse(await line());
      assert.deepEqual(final, { calls: perProcess, probes: mode === "noop" ? 0 : perProcess });
      calls += final.calls;
      probes += final.probes;
      assert((await lines.next()).done, "不应多返回结果");
      assert.equal(await closed, 0, mode + "：子进程退出异常");
      if (failure) throw failure;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    }
  }
  report({ mode, reuse, warmup: 1, starts: startup.length, calls, probes, childReadyRss: rss,
    startupMs: startup.map(round), total: timing(total), stageMedianMs: {
      write: timing(write).p50Ms, read: timing(read).p50Ms, decode: timing(decode).p50Ms, check: timing(check).p50Ms,
    } });
}

// 相同值、相同次数。只测本地字节往返；node:v8 不是跨语言协议。
function codecs() {
  const sample = { streams: [{ width: 1920 }], name: "样片", tags: [null, Number.MAX_SAFE_INTEGER, -0.5] };
  for (const count of [1, 1000]) {
    const input = Array.from({ length: count }, (_, id) => ({ id, ...structuredClone(sample) }));
    for (const codec of ["json", "node:v8"]) {
      const encode = [], decode = [], total = [];
      let bytes = 0;
      for (let i = 0; i < 25; i++) {
        const start = performance.now();
        const buffer = codec === "json" ? Buffer.from(JSON.stringify(input)) : serialize(input);
        const sent = performance.now();
        const value: unknown = codec === "json" ? JSON.parse(buffer.toString()) : deserialize(buffer);
        const end = performance.now();
        assert.deepEqual(value, input);
        bytes = buffer.length;
        if (i < 5) continue;
        encode.push(sent - start);
        decode.push(end - sent);
        total.push(end - start);
      }
      report({ codec, count, bytes, warmup: 5, encode: timing(encode), decode: timing(decode), total: timing(total) });
    }
  }
}

async function workers() {
  const before = process.memoryUsage.rss();
  const startWorkers = performance.now();
  const readers: Worker[] = [];
  const signal = AbortSignal.timeout(8000);
  try {
    for (let i = 0; i < 2; i++) readers.push(new Worker(new URL("./handoff-worker.ts", import.meta.url)));
    const ready = await Promise.all(readers.map(w => once(w, "message", { signal })));
    assert.deepEqual(ready, [["ready"], ["ready"]]);
    report({ workerCount: readers.length, startupMs: round(performance.now() - startWorkers),
      rssBefore: before, rssReady: process.memoryUsage.rss() });
    for (const size of [109, 107781, 1024 * 1024]) {
      const original = new Uint8Array(size);
      const modes = [
        { mode: "direct", targets: [] },
        { mode: "copy1", targets: [readers[0]] },
        { mode: "transfer1", targets: [readers[0]] },
        { mode: "copy2", targets: readers },
        { mode: "shared2", targets: readers },
      ].map(test => ({ ...test, times: new Array<number>() }));
      for (let i = 0; i < 25; i++) {
        original.fill(i + 1);
        const expected = size * (i + 1);
        for (const { mode, targets, times } of modes) {
          const transfer = mode === "transfer1";
          // 单读者接管生产方已有的独占缓冲，不计造样；双读者保留原件，共享也要付首次复制。
          const source = transfer ? new Uint8Array(size).fill(i + 1) : original;
          const start = performance.now();
          let buffer: ArrayBufferLike = source.buffer;
          if (mode === "shared2") {
            buffer = new SharedArrayBuffer(size);
            new Uint8Array(buffer).set(source);
          }
          const results = mode === "direct" ? [sum(buffer)] : await Promise.all(targets.map(async w => {
            const reply = once(w, "message", { signal });
            w.postMessage(buffer, transfer ? [source.buffer] : []);
            return (await reply)[0];
          }));
          const elapsed = performance.now() - start;
          assert.equal(source.byteLength, transfer ? 0 : size);
          assert.deepEqual(results, targets.length === 2 ? [expected, expected] : [expected]);
          if (i >= 5) times.push(elapsed);
        }
      }
      // 按消息语义计载荷副本，不推断物理内存分配；共享只适用于约定不修改的可信读者。
      for (const { mode, targets, times } of modes) report({ mode, size, warmup: 5,
        readBytes: size * Math.max(targets.length, 1),
        copyBytes: size * (mode === "transfer1" ? 0 : mode === "shared2" ? 1 : targets.length),
        total: timing(times) });
    }
  } finally {
    await Promise.all(readers.map(w => w.terminate()));
  }
  report({ rssAfterTerminate: process.memoryUsage.rss() });
}

export async function measure(probe: string) {
  report({ node: process.version, platform: process.platform, arch: process.arch, memoryBefore: process.memoryUsage() });
  for (const mode of ["noop", "check"] as const) {
    await program(probe, mode, false);
    await program(probe, mode, true);
  }
  codecs();
  await workers();
  report({ memoryAfter: process.memoryUsage() });
}
