// 一个进程内分开记录导入、打开、首次调用与稳定循环；内存取主动 GC 后的存活量。
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

const start = performance.now();
const { createRuntime } = await import("@just-run/runtime");
const runtimeMs = performance.now() - start;
const actionsStart = performance.now();
const { openActions } = await import("@just-run/runtime/actions");
console.log({ runtimeImportMs: runtimeMs, actionsImportMs: performance.now() - actionsStart });
const count = value => value.length;
const checked = { default: count, readOnly: true, schema: { type: "string" }, resultSchema: { type: "integer" } };
for (const kind of ["bare", "plain", "schema", "nested", "declared"]) {
  global.gc();
  const first = performance.now();
  const jr = kind === "bare" ? null : kind === "declared" ? await openActions("./jr.yaml") : createRuntime({
    plugins: {
      count: kind === "plain" ? count : checked,
      route: { slots: ["/from"], default: ({ from }, ctx) => ctx.get(from) },
    },
  });
  const call = !jr ? () => count("hello") : kind === "nested"
    ? () => jr.call("route", { from: { $count: "hello" } }) : () => jr.call("count", "hello");
  const ready = performance.now();
  const value = await call();
  const end = performance.now();
  assert.equal(value, 5);
  for (let i = 0; i < 500; i++) await call();
  global.gc();
  const before = process.memoryUsage();
  const runs = 10000;
  let sum = 0;
  const begin = performance.now();
  for (let i = 0; i < runs; i++) sum += await call();
  const total = performance.now() - begin;
  assert.equal(sum, 5 * runs);
  global.gc();
  const stable = process.memoryUsage();
  await jr?.close();
  global.gc();
  const after = process.memoryUsage();
  console.log(JSON.stringify({ kind, prepareMs: ready - first, firstMs: end - ready, runs, stableUs: total * 1000 / runs,
    heapBefore: before.heapUsed, stableHeap: stable.heapUsed, stableRss: stable.rss, heapAfterClose: after.heapUsed }));
}
