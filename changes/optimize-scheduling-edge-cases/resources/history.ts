// 独立进程，使用进程内宿主和隔离的状态文件。只复制已经确认的检查点和增量。
import assert from "node:assert/strict";
import { cp, mkdir, mkdtempDisposable, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { openHost } from "../../../src/host.ts";
import { object } from "../../../src/model.ts";
import { changes, prepareSnapshot, replay, type Snapshot } from "../../../src/store-snapshot.ts";
import { Ready } from "../../../vendor/scheduler-core/src/ready.ts";
import { State } from "../../../vendor/scheduler-core/src/state.ts";

type Host = Awaited<ReturnType<typeof openHost>>;

async function lease(host: Host, id: string, op: "acquire" | "query" | "release", status: string) {
  const owner = "worker-" + id;
  const result = await host.manage("lease", { id, owner, op, ...(op === "acquire" && { uses: { gpu: 1 } }) });
  assert.deepEqual(result, { id, owner, status });
}

async function drain(host: Host, core: State) {
  const start = core.admissionChecks;
  for (const id of ["A", "B", "C"]) {
    await lease(host, id, "query", "granted");
    assert.equal(core.usage().quotas["shared:gpu"].used, 1);
    if (id !== "C") await lease(host, "C", "query", "queued");
    await lease(host, id, "release", "released");
    await setImmediate();
  }
  assert.equal(core.usage().quotas["shared:gpu"].used, 0);
  assert.deepEqual(core.admissionQueue().entries, []);
  const drained = core.admissionChecks;
  await lease(host, "D", "acquire", "granted");
  assert.equal(core.usage().quotas["shared:gpu"].used, 1);
  await lease(host, "D", "release", "released");
  assert.equal(core.usage().quotas["shared:gpu"].used, 0);
  return { checks: drained - start, freshChecks: core.admissionChecks - drained };
}

// 对落盘输入单独调用原函数。只数读取的行槽，不把引用区间数当作访问次数。
function counted(snapshot: Snapshot, read: () => void) {
  return { ...snapshot, rows: new Proxy(snapshot.rows, {
    get(rows, key) {
      if (typeof key === "string" && /^\d+$/.test(key)) read();
      return Reflect.get(rows, key);
    },
  }) };
}

async function journal(state: string, h: number) {
  const base = await readFile(state, "utf8");
  const checkpoint: unknown = JSON.parse(base);
  assert(object(checkpoint) && checkpoint.format === 2 && object(checkpoint.data));
  const { data } = checkpoint;
  assert(object(data.scheduler));
  assert.deepEqual(data.scheduler.pausedLimits, ["io"]);
  const paused = prepareSnapshot(data);
  const active = prepareSnapshot({ ...data, scheduler: { ...data.scheduler, pausedLimits: [] } }, paused);
  const files = await readdir(state + ".journal");
  assert.equal(files.length, 1);
  const log = await readFile(join(state + ".journal", files[0]), "utf8");
  const lines = log ? log.trimEnd().split("\n") : [];
  assert.equal(lines.length, h);
  let diffReads = 0, replayReads = 0;
  const diff = () => { diffReads++; };
  let last = paused;
  for (const [index, line] of lines.entries()) {
    const entry: unknown = JSON.parse(line);
    assert(object(entry));
    const next = index % 2 ? paused : active;
    assert.deepEqual(changes(counted(last, diff), counted(next, diff)), entry.parts);
    last = replay(counted(last, () => { replayReads++; }), entry);
    assert.deepEqual(last.rows, next.rows);
    assert.equal(last.checksum, next.checksum);
  }
  assert.equal(last.checksum, h % 2 ? active.checksum : paused.checksum);
  const rows = active.rows.length;
  assert.equal(paused.rows.length, rows + 1);
  assert.equal(replayReads, rows * h);
  assert.equal(diffReads, Math.floor(h / 2) * (4 * rows + 12) + (h % 2) * (2 * rows + 3));
  return {
    scheduler: data.scheduler,
    measures: { rows, baseBytes: Buffer.byteLength(base), logBytes: Buffer.byteLength(log), diffReads, replayReads },
  };
}

test("同一张在途票与两个等待者：分别增加已释放票数和连续增量数", async t => {
  const local = join(import.meta.dirname, "../../../.local");
  await mkdir(local, { recursive: true });
  await using dir = await mkdtempDisposable(join(local, "jr-history-"));
  const previous = process.env.JR_HOME;
  process.env.JR_HOME = dir.path;
  t.after(() => {
    if (previous === undefined) delete process.env.JR_HOME;
    else process.env.JR_HOME = previous;
  });
  const config = { configPath: join(dir.path, "host.json"), log: undefined, config: { init: { limits: { gpu: 1, io: 1 } } } };
  const error = console.error;
  t.mock.method(console, "error", (...args: unknown[]) => {
    if (!String(args[0]).startsWith('{"kind":')) error(...args);
  });
  const restores = t.mock.method(State, "restore").mock;
  const refreshes = t.mock.method(Ready.prototype, "refresh").mock;
  const snapshots = t.mock.method(State.prototype, "snapshot").mock;
  const samples = [];
  for (const n of [0, 2, 4, 8, 16]) {
    const state = join(dir.path, "source-" + n);
    const seed = await openHost({ ...config, state });
    try {
      for (let i = 0; i < n; i++) {
        await lease(seed, "old" + i, "acquire", "granted");
        await lease(seed, "old" + i, "release", "released");
      }
      await lease(seed, "A", "acquire", "granted");
      await lease(seed, "B", "acquire", "queued");
      await lease(seed, "C", "acquire", "queued");
    } finally {
      await seed.close();
    }

    // 从完整 v1 开始，先暂停空闲池，得到同一代 v2 检查点。每对恢复、暂停都回到原状态。
    restores.resetCalls();
    const source = await openHost({ ...config, state });
    try {
      const original = restores.calls[0]?.result;
      assert(original);
      await source.manage("pause-limit", { name: "io" });
      const baseline = original.snapshot();
      assert.deepEqual(baseline.admission.map(row => row.id), ["lease:B", "lease:C"]);
      assert.equal(baseline.tasks.filter(row => row.status === "succeeded").length, n);
      const lengths = n === 4 ? [0, 1, 2, 4, 8, 16] : [2];
      let history = 0;
      for (const h of lengths) {
        snapshots.resetCalls();
        for (let i = history; i < h; i++) await source.manage(i % 2 ? "pause-limit" : "resume-limit", { name: "io" });
        const calls = snapshots.calls;
        assert.equal(calls.length, h - history);
        history = h;
        for (const { result } of calls) assert.deepEqual(result, baseline);
        const { scheduler, measures } = await journal(state, h);
        assert.deepEqual(scheduler.state, baseline);
        assert.equal(measures.rows, 73 + 3 * n);
        const copy = state + "-h" + h;
        await cp(state, copy);
        await cp(state + ".journal", copy + ".journal", { recursive: true });
        restores.resetCalls();
        refreshes.resetCalls();
        const restored = await openHost({ ...config, state: copy });
        try {
          assert.equal(restores.callCount(), 1);
          const { arguments: args, result: core } = restores.calls[0];
          assert.deepEqual(args, [baseline, [], "host"]);
          assert(core);
          assert.deepEqual(core.snapshot(), baseline);
          const refresh = refreshes.callCount();
          assert.equal(refresh, n + 3);
          await setImmediate(); // 恢复时第一次空选不计入后续归还。
          const coldChecks = core.admissionChecks;
          // 奇数条时终态不同于检查点，读者若跳过整段增量也会被发现。
          const view = await restored.manage("inspect", {});
          assert(object(view) && "pausedLimits" in view);
          assert.deepEqual(view.pausedLimits, h % 2 ? [] : ["io"]);
          const result = await drain(restored, core);
          samples.push({ n, h, ...measures, refresh, coldChecks, ...result });
        } finally {
          await restored.close();
        }
      }
      const uninterrupted = await drain(source, original);
      assert(uninterrupted.checks > 0 && uninterrupted.freshChecks > 0);
      for (const sample of samples.filter(row => row.n === n)) assert.partialDeepStrictEqual(sample, uninterrupted);
    } finally {
      await source.close();
    }
  }
  console.table(samples);
});
