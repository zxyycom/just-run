// 从 JR 根目录单独运行。只用进程内宿主、合成动作和 hostFixture 的临时 JR_HOME。
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { instrument } from "./instrument.mjs";

const probe = {
  reset() {
    this.saves = [];
    this.replayed = this.checked = 0;
  },
  prepare(kind, snapshot) {
    assert(!snapshot.prefix);
    const body = snapshot.rows.join("");
    const results = body.split('"result":"' + this.payload + '"').length - 1;
    this.saves.push({ kind, rows: snapshot.rows.length, bytes: Buffer.byteLength(body), results,
      reads: 0, indexed: 0, confirmed: 0 });
  },
  watch(rows) {
    const save = this.saves.at(-1);
    return new Proxy(rows, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) save.reads++;
        return Reflect.get(target, key);
      },
    });
  },
  commit(kind, data) {
    this.saves.at(-1).confirmed++;
    if (this.cut && kind === "call" && data.calls[0]?.state.status === "done") {
      assert(data.batches[0].items.every(item => !item.outcome));
      this.calls = data.calls;
      this.cut();
      this.cut = undefined;
    }
    if (kind === "settle" || kind === "resume-limit") assert.deepEqual(data.calls, this.calls);
  },
};

instrument({
  "plugins/just-run/service/host/host.ts": [
    ["previous = snapshot;", "globalThis.probe.prepare(kind, snapshot); previous = snapshot;"],
    ["notify(kind);", "globalThis.probe.commit(kind, data); notify(kind);"],
    ["for (const at of Object.keys(positions)) {",
      "for (const at of Object.keys(positions)) { if (globalThis.probe.saves.length) globalThis.probe.saves.at(-1).indexed++;"],
    ["isDeepStrictEqual(fact.result, outcome.result)", "(globalThis.probe.checked++, isDeepStrictEqual(fact.result, outcome.result))"],
  ],
  "plugins/just-run/service/state/snapshot.ts": [
    ["const old = before.rows;", "const old = globalThis.probe.watch(before.rows);"],
    ["const rows = after.rows;", "const rows = globalThis.probe.watch(after.rows);"],
    ["rows.push(before.rows[i]);", "(globalThis.probe.replayed++, rows.push(before.rows[i]));"],
  ],
}, probe);

const { hostFixture, waitForReceipt } = await import("../../../../../tests/support/host.ts");

function copy(source, target) {
  cpSync(source, target);
  cpSync(source + ".journal", target + ".journal", { recursive: true });
}

async function journal(source) {
  const dir = source + ".journal";
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  return readFile(join(dir, files[0]), "utf8");
}

async function settlements(source, prior, n, expected) {
  const saves = probe.saves.filter(row => row.kind === "settle");
  assert.deepEqual(saves.map(s => s.results), expected);
  assert(saves.every(s => s.confirmed === 1 && s.indexed === n));
  const log = await journal(source);
  assert(log.startsWith(prior));
  const delta = log.slice(prior.length);
  const entries = delta.trimEnd().split("\n").map(line => JSON.parse(line));
  assert.equal(entries.length, saves.length);
  const literals = entries.flatMap(e => e.parts).filter(part => typeof part === "string");
  assert.equal(literals.filter(row => row.includes('"result":"' + probe.payload + '"')).length, n);
  const sum = key => saves.reduce((count, row) => count + row[key], 0);
  return { commits: saves.length, results: sum("results"), indexed: sum("indexed"),
    bytes: sum("bytes"), reads: sum("reads"), delta: Buffer.byteLength(delta) };
}

test("同键根调用：结算、空闲池切换与重开", async t => {
  const { file, open, put, close } = await hostFixture(t);
  const error = console.error;
  t.mock.method(console, "error", (...args) => {
    if (!String(args[0]).startsWith('{"kind":')) error(...args);
  });
  await put("shared.mjs", `
    export const key = () => "one";
    export default () => { globalThis.probe.runs++; return globalThis.probe.payload; };
  `);
  const init = { limits: { io: 1 }, plugins: { a: { module: "./shared.mjs" } } };
  const single = [], groups = [];
  for (const [n, width] of [[2, 8], [4, 8], [8, 8], [16, 8], [16, 64]]) {
    const state = "run-" + n + "-" + width;
    const source = file(state);
    const interrupted = state + "-before-settle";
    const replay = state + "-one-delta";
    for (const name of [state, interrupted, replay]) await put(name + ".json", { state: name, init });
    probe.payload = "x".repeat(width);
    probe.runs = 0;
    probe.reset();
    probe.cut = () => copy(source, file(interrupted));
    let host = await open(state + ".json");
    const tasks = Array.from({ length: n }, (_, i) => ({ id: "t" + i, run: { $a: i } }));
    await host.submit("batch", { tasks });
    const done = await waitForReceipt(host, "batch", view => view.status === "done");
    assert.equal(done.items.length, n);
    assert(done.items.every(item => item.result === probe.payload));
    assert.equal(probe.runs, 1);
    assert(!probe.cut);
    const prior = await journal(file(interrupted));
    const normal = await settlements(source, prior, n, tasks.map((_, i) => i + 2));
    await close();
    const saved = JSON.parse(await readFile(source, "utf8")).data;
    assert.equal(saved.calls.length, 1);
    assert.equal(saved.scheduler.state.tasks.length, 1);

    // 同一已确认调用、零个已写回的根项。恢复后分别核对回执与关系图的两处差异。
    probe.reset();
    host = await open(interrupted + ".json");
    assert.deepEqual(await host.query("batch"), done);
    const recovered = await settlements(file(interrupted), prior, n, [n + 1]);
    await close();
    const other = JSON.parse(await readFile(file(interrupted), "utf8")).data;
    const gap = saved.scheduler.relations.revision - other.scheduler.relations.revision;
    assert.equal(gap, n);
    assert.deepEqual(other.scheduler.relations.needs, []);
    assert.deepEqual(other.scheduler.relations.add.pop(), { id: saved.calls[0].callId, onDemand: true });
    other.scheduler.relations.revision += gap;
    assert.deepEqual(other, saved);
    probe.reset();
    host = await open(interrupted + ".json");
    assert.deepEqual(await host.query("batch"), done);
    assert.equal((await host.control("batch", "cleanup")).removed, true);
    await close();
    const cleared = JSON.parse(await readFile(file(interrupted), "utf8")).data;
    assert.deepEqual(cleared.scheduler.relations.add, []);
    groups.push({ n, width, ...normal, recoveredResults: recovered.results, recoveredBytes: recovered.bytes,
      recoveredReads: recovered.reads, recoveredDelta: recovered.delta, gap });

    // 从正常关闭的完整快照重开，暂停 IO 得到新检查点；只计随后移除一行的提交。
    probe.reset();
    host = await open(state + ".json");
    assert.deepEqual((await host.manage("pause-limit", { name: "io" })).pausedLimits, ["io"]);
    const base = JSON.parse(await readFile(source, "utf8"));
    assert.equal(base.format, 2);
    assert.deepEqual(base.data, { ...saved, scheduler: { ...saved.scheduler, pausedLimits: ["io"] } });
    probe.reset();
    const view = await host.manage("resume-limit", { name: "io" });
    assert.equal(view.items.length, 1);
    assert.deepEqual(view.pausedLimits, []);
    assert.deepEqual(await host.manage("resume-limit", { name: "io" }), view);
    assert.deepEqual(await host.manage("set-limit", { name: "io", value: 1 }), view);
    assert.equal(probe.saves.length, 2);
    const [change, repeat] = probe.saves;
    assert.equal(change.kind, "resume-limit");
    assert.equal(change.results, n + 1);
    assert.equal(change.reads, 2 * change.rows + 3);
    assert.equal(change.confirmed, 1);
    assert.equal(change.indexed, n);
    assert.deepEqual(repeat, { ...change, reads: 0, indexed: 0, confirmed: 0 });
    const log = await journal(source);
    const { parts, sequence } = JSON.parse(log);
    assert.equal(sequence, 1);
    const cut = parts[0][1];
    assert.deepEqual(parts, [[0, cut], [cut + 1, change.rows - cut]]);
    copy(source, file(replay));
    await close();

    probe.reset();
    host = await open(replay + ".json");
    assert.deepEqual(await host.manage("inspect", {}), view);
    assert.deepEqual(await host.submit("batch", { tasks }), done);
    assert.equal(probe.runs, 1);
    assert.equal(probe.replayed, change.rows);
    assert.equal(probe.checked, n);
    assert.equal(probe.saves.length, 0);
    single.push({ n, width, ...change, delta: Buffer.byteLength(log), replayed: probe.replayed, checked: probe.checked });
    await close();
  }
  const [a, b] = single.slice(-2), [c, d] = groups.slice(-2);
  const extra = b.width - a.width;
  assert.equal(b.bytes - a.bytes, a.results * extra);
  assert.equal(b.delta, a.delta);
  assert.equal(d.bytes - c.bytes, c.results * extra);
  assert.equal(d.delta - c.delta, c.n * extra);
  console.table(single);
  console.table(groups);
});
