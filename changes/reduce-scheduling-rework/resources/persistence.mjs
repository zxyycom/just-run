// 从 JR 根运行；--baseline 只把本次涉及的三个模块换回 3057d70，其他依赖和输入不变。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const baseline = process.argv.includes("--baseline");
const sources = new Map();
function instrument(path, edits) {
  let source = baseline ? execFileSync("git", ["show", "3057d70:" + path], { encoding: "utf8" }) : readFileSync(path, "utf8");
  for (const [before, after] of edits) {
    assert.equal(source.split(before).length, 2, path + ": " + before);
    source = source.replace(before, () => after);
  }
  sources.set(pathToFileURL(path).href, source);
}
instrument("src/runtime.ts", []);
instrument("src/store-snapshot.ts", [["JSON.stringify(row)", "globalThis.probe.encode(row)"]]);
instrument("src/host.ts", [
  ["const snapshot = prepareSnapshot(", "globalThis.probe.begin(); const snapshot = prepareSnapshot("],
  ["previous = snapshot;", "globalThis.probe.prepared(data, snapshot); previous = snapshot;"],
  ["savedRevision = data.scheduler.state.revision;", "globalThis.probe.indexed = 0; savedRevision = data.scheduler.state.revision;"],
  ["for (const at of Object.keys(positions)) {", "for (const at of Object.keys(positions)) { globalThis.probe.indexed++;"],
  ["notify(kind);", "globalThis.probe.commit(kind, data, snapshot); notify(kind);"],
]);
registerHooks({ load(url, context, next) {
  if (!sources.has(url)) return next(url, context);
  return { format: "module-typescript", source: sources.get(url), shortCircuit: true };
} });
const { hostFixture, waitForReceipt } = await import("../../../tests/support/host.ts");

const probe = globalThis.probe = {
  saved: new WeakMap(),
  begin() { this.receipts = this.calls = 0; },
  encode(row) {
    if (row?.outcome?.status === "done") this.receipts++;
    if (row?.callId && row.state?.status === "done") this.calls++;
    return JSON.stringify(row);
  },
  prepared(data, snapshot) {
    const body = snapshot.rows.join("");
    assert.equal(body, JSON.stringify(data));
    this.saved.set(snapshot, { receipts: this.receipts, calls: this.calls, bytes: Buffer.byteLength(body) });
  },
  commit(kind, data, snapshot) {
    if (kind === "call" && this.cut && data.calls[0]?.state.status === "done") {
      assert(data.batches[0].items.every(item => !item.outcome));
      this.cut();
      this.cut = undefined;
    }
    if (kind === "settle" || kind === "resume-limit") this.records.push({ ...this.saved.get(snapshot), indexed: this.indexed });
  },
};

function journal(path) {
  const directory = path + ".journal";
  const files = readdirSync(directory);
  assert.equal(files.length, 1);
  return readFileSync(join(directory, files[0]), "utf8");
}

test("同键位置逐项提交、调用确认后中断、恢复与清理重交", async t => {
  const { file, put, close, open } = await hostFixture(t);
  const error = console.error;
  t.mock.method(console, "error", (...args) => { if (!String(args[0]).startsWith('{"kind":')) error(...args); });
  await put("shared.mjs", `
    export const key = () => "one";
    export default () => { globalThis.probe.runs++; return globalThis.probe.payload; };
  `);
  const init = { limits: { io: 1 }, plugins: { a: { module: "./shared.mjs" } } };
  const samples = [];
  for (const [n, width] of [[2, 8], [4, 8], [8, 8], [16, 8], [16, 64]]) {
    const state = "run-" + n + "-" + width, cut = state + "-cut";
    for (const name of [state, cut]) await put(name + ".json", { state: name, init });
    probe.payload = "x".repeat(width);
    probe.records = [];
    probe.runs = 0;
    probe.cut = () => {
      cpSync(file(state), file(cut));
      cpSync(file(state) + ".journal", file(cut) + ".journal", { recursive: true });
    };
    let host = await open(state + ".json");
    const tasks = Array.from({ length: n }, (_, i) => ({ id: "t" + i, run: { $a: i } }));
    await host.submit("batch", { tasks });
    const done = await waitForReceipt(host, "batch", view => view.status === "done");
    assert(done.items.every(item => item.result === probe.payload));
    assert.equal(probe.records.length, n);
    const sum = key => probe.records.reduce((value, row) => value + row[key], 0);
    const prefix = journal(file(cut)), log = journal(file(state));
    assert(log.startsWith(prefix));
    const delta = log.slice(prefix.length);
    assert.equal(delta.trimEnd().split("\n").length, n);
    const normal = { n, width, commits: probe.records.length, receipts: sum("receipts"), calls: sum("calls"),
      indexed: sum("indexed"), bytes: sum("bytes"), delta: Buffer.byteLength(delta) };
    assert.deepEqual([normal.receipts, normal.calls, normal.indexed], baseline ? [n * (n + 1) / 2, n, n * n] : [n, n, 0]);
    await close();
    probe.records = [];
    host = await open(cut + ".json");
    assert.deepEqual(await host.query("batch"), done);
    assert.equal(probe.records.length, 1);
    const [recovered] = probe.records;
    assert.deepEqual([recovered.receipts, recovered.calls, recovered.indexed], [n, 1, baseline ? n : 0]);
    await host.manage("pause-limit", { name: "io" });
    await host.manage("resume-limit", { name: "io" });
    const [, idle] = probe.records;
    assert.deepEqual([idle.receipts, idle.calls, idle.indexed], [baseline ? n : 0, 1, baseline ? n : 0]);
    samples.push({ ...normal, recoveredBytes: recovered.bytes, idleReceipts: idle.receipts });
    host = await open(cut + ".json");
    assert.deepEqual(await host.submit("batch", { tasks }), done);
    assert.equal(probe.runs, 1);
    assert.equal((await host.control("batch", "cleanup")).removed, true);
    probe.payload = { nested: ["新值"] };
    await host.submit("batch", { tasks });
    const next = await waitForReceipt(host, "batch", view => view.status === "done");
    assert.notEqual(next.submissionId, done.submissionId);
    assert.equal(probe.runs, 2);
    next.items[0].result.nested[0] = "外改";
    probe.payload.nested[0] = "插件改";
    host = await open(cut + ".json");
    for (const item of (await host.query("batch")).items) assert.deepEqual(item.result, { nested: ["新值"] });
    await close();
  }
  console.log(process.platform, process.version, baseline ? "3057d70" : "workspace");
  console.table(samples);
});
