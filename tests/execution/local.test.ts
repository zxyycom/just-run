import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { counts } from "../../examples/plugins/counts.mjs";
import { loadRegistry } from "../../plugins/local/modules.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { executeBatch } from "../../plugins/execution/index.ts";
import { object, type Binding, type Context, type Json } from "../../plugins/contracts/model.ts";
import { expand, expandRequest } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";

const examples = join(import.meta.dirname, "../../examples");
const config = join(examples, "local.yaml");

test("三镜头预览不求键或执行，运行按项交付预览中的输入", async () => {
  const registry = await loadRegistry(config);
  const raw = await readDocument(join(examples, "shots.yaml"));
  assert(object(raw) && object(raw.variants));
  const variants = structuredClone(raw.variants);
  const before = { ...counts };
  const request = expandRequest(raw, registry);
  const preview = await executeBatch({ registry, request }, true);
  assert.deepEqual(counts, before);
  assert.equal(preview.length, 3);
  const rows = await executeBatch({ registry, request });
  assert.equal(counts.generate - before.generate, 3);
  assert.equal(rows.length, 3);
  for (const [id, duration] of [["wide", 5], ["close", 5], ["pull-back", 10]] as const) {
    const variant = variants[id];
    assert(object(variant) && typeof variant.prompt === "string");
    const task = preview.find(item => item.id === id);
    assert(task?.action === "video-a" && object(task.input));
    assert.equal(task.input.prompt, variant.prompt);
    assert.equal(task.input.duration, duration);
    const base = id === "pull-back" ? "/variants/pull-back" : "/run/$video-a";
    assert.equal(task.sources["/duration"], base + "/duration");
    const result = rows.find(item => item.id === id)?.result;
    assert.partialDeepStrictEqual(result, { duration, prompt: variant.prompt });
  }
});

function shot(from: Json, via: Json = { "$image-host-a": {} }) {
  return { "$video-a": {
    prompt: "test", duration: 1, ratio: "16:9", media: [{ role: "reference_image", from, via }],
  } };
}

test("预览拒绝给回调占位提前传实参", async () => {
  const registry = await loadRegistry(config);
  const before = { ...counts };
  const run = shot("a", { "$image-host-a": "frame" });
  const request = expandRequest({ run }, registry);
  await assert.rejects(executeBatch({ registry, request }, true), /media\/0\/via.*占位/);
  assert.deepEqual(counts, before);
});

test("get 在上传动作求键或外发前拒绝非只读目标", async () => {
  const registry = await loadRegistry(config);
  const request = expandRequest({ run: shot({ "$image-host-a": "forbidden" }) }, registry);
  const { uploadKey, upload } = counts;
  await assert.rejects(executeBatch({ registry, request }), /只读/);
  assert.equal(counts.uploadKey, uploadKey);
  assert.equal(counts.upload, upload);
});

test("首位等待者退出不撤销共享工作，失败时再回收并通知另一位", { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers<Context>();
  const finish = Promise.withResolvers<void>();
  let starts = 0;
  const runtime = createRuntime(new Map<string, Binding>([["work", { version: "1", plugin: {
    async default(_, ctx) {
      starts++;
      entered.resolve(ctx);
      await finish.promise;
      throw new Error("工作失败");
    },
  } }]]));
  const task = { id: "one", action: "work", input: null, sources: {} };
  const stop = new AbortController();
  const first = runtime.run([task], "batch", stop.signal);
  const other = runtime.run([task], "batch");
  const settled = Promise.allSettled([first, other]);
  try {
    const { signal, discardSignal } = await Promise.race([
      entered.promise, first.then(() => assert.fail("工作未启动就返回")),
    ]);
    assert(discardSignal);
    stop.abort();
    await assert.rejects(first, /取消/);
    assert.equal(signal.aborted, false);
    assert.equal(discardSignal.aborted, false);
    finish.resolve();
    await assert.rejects(other, /工作失败/);
    assert.equal(discardSignal.aborted, true);
    assert.equal(starts, 1);
  } finally {
    finish.resolve();
    await settled;
  }
});

test("恢复按项名重放原批；新批次独立生成，只复用同键的读取和上传", async () => {
  const registry = await loadRegistry(config);
  const runtime = createRuntime(registry);
  const run = shot({ $eagle: "a" });
  const tasks = expand({ run, variants: { left: {}, right: {} } }, registry);
  const before = { ...counts };
  const effects = () => ({
    read: counts.read - before.read, upload: counts.upload - before.upload, generate: counts.generate - before.generate,
  });
  const first = await runtime.run(tasks, "original");
  assert.deepEqual(effects(), { read: 1, upload: 1, generate: 2 });
  const restored = createRuntime(registry, JSON.parse(JSON.stringify(runtime.snapshot())));
  const replay = await restored.run(tasks.toReversed(), "original");
  assert.deepEqual(new Set(replay), new Set(first));

  const next = expand({ tasks: [{ id: "right", run }, { id: "left", run: shot({ $eagle: "b" }) }] }, registry);
  await assert.rejects(restored.run(next, "original"), /原位置/);
  assert.deepEqual(effects(), { read: 1, upload: 1, generate: 2 });
  const second = await restored.run(next, "new");
  assert.deepEqual(effects(), { read: 2, upload: 2, generate: 4 });
  assert.partialDeepStrictEqual(second.find(row => row.id === "left")?.result, {
    media: [{ value: "offline://image-host-a/eagle/b" }],
  });
});
