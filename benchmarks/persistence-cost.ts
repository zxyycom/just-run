// node benchmarks/persistence-cost.ts。比较同一串宿主保存输入；不启动调度器或外部服务。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { cp, mkdtempDisposable, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { object } from "../packages/runtime/core/model.ts";
import { openStore, prepareSnapshot } from "../plugins/just-run/service/state/store.ts";

const updates = 16;
const warm = 3;
const resultBytes = 1024;
const size = async (file: string) => (await stat(file)).size;
const ms = (n: number) => Number(n.toFixed(2));
function steadyMedianMs(values: number[]) {
  const samples = values.slice(1 + warm).sort((a, b) => a - b);
  assert(samples.length > 0);
  return ms((samples[Math.floor((samples.length - 1) / 2)] + samples[Math.floor(samples.length / 2)]) / 2);
}

async function compare(rows: number) {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-persist-cost-"));
  const full = join(dir.path, "full");
  const delta = join(dir.path, "delta");
  const crash = join(dir.path, "crash");
  const history = Array.from({ length: rows }, (_, id) => ({ id, result: "x".repeat(resultBytes) }));
  const data = {
    batches: [{ id: "原批", items: history }],
    calls: history.map(({ id }) => ({ callId: String(id), progress: 0 })),
    scheduler: { admissionVersion: 2, state: { tasks: history.map(({ id }) => ({ id, run: String(id) })) } },
  };
  await using stores = new AsyncDisposableStack();
  const fullStore = await openStore(full);
  stores.defer(() => fullStore.close());
  const deltaStore = await openStore(delta);
  stores.defer(() => deltaStore.close());
  let fullBytes = 0;
  const fullMs: number[] = [], deltaMs: number[] = [];
  const encodeFull: number[] = [], encodeDelta: number[] = [];
  async function saveFull() {
    const start = performance.now();
    const body = JSON.stringify(data);
    const content = '{"format":1,"data":' + body + ',"checksum":"' + hash("sha256", body) + '"}';
    encodeFull.push(performance.now() - start);
    await fullStore.saveJson(content);
    fullMs.push(performance.now() - start);
  }
  async function saveDelta() {
    const start = performance.now();
    const snapshot = prepareSnapshot(data);
    encodeDelta.push(performance.now() - start);
    await deltaStore.saveSnapshot(snapshot);
    deltaMs.push(performance.now() - start);
  }
  await saveFull();
  await saveDelta();
  const initialFull = await size(full);
  const initialDelta = await size(delta);
  for (let n = 1; n <= updates; n++) {
    data.calls[rows - 1].progress = n;
    if (n % 2) { await saveDelta(); await saveFull(); }
    else { await saveFull(); await saveDelta(); }
    fullBytes += await size(full);
  }
  // 文件内容字节，不含两种方案的目录元数据；计数读取不在计时段内。
  const segments = await readdir(delta + ".journal");
  assert.equal(segments.length, 1, "本对照只计同一检查点后的连续写入");
  const journal = join(delta + ".journal", segments[0]);
  const deltaBytes = await size(journal);
  assert.equal((await readFile(journal, "utf8")).trimEnd().split("\n").length, updates);
  assert(deltaBytes < initialFull, "全部单行变化的写入量应小于重写一次历史");
  await cp(delta, crash);
  await cp(delta + ".journal", crash + ".journal", { recursive: true });
  await stores.disposeAsync();
  const expected: unknown = JSON.parse(await readFile(full, "utf8"));
  assert(object(expected));
  assert.deepEqual(expected.data, data);
  assert.deepEqual(JSON.parse(await readFile(delta, "utf8")), expected);
  const start = performance.now();
  const recovered = await openStore(crash);
  const reopenMs = ms(performance.now() - start);
  try {
    assert.deepEqual(recovered.saved, expected);
  } finally {
    await recovered.close();
  }
  // 首次完整保存不进入稳态样本，干净关闭多写的一份 v1 也计入总量。
  return {
    rows, fullBytes, deltaBytes, fullTotal: fullBytes + initialFull,
    deltaTotal: deltaBytes + initialDelta + await size(delta),
    fullEncodeMs: steadyMedianMs(encodeFull), deltaEncodeMs: steadyMedianMs(encodeDelta),
    fullSaveMs: steadyMedianMs(fullMs), deltaSaveMs: steadyMedianMs(deltaMs), reopenMs,
  };
}

console.log(process.platform, process.version, { updates, warm, timing: "单次中位毫秒，重开为单次样本" });
const small = await compare(64);
const large = await compare(512);
console.table([small, large]);
assert(large.deltaBytes - small.deltaBytes < updates * resultBytes,
  "历史扩大八倍，平均每次增量不应多写一条无关结果");
