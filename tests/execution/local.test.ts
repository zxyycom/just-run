import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { counts } from "../../examples/plugins/counts.mjs";
import { loadRegistry } from "../../plugins/local/modules.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { executeBatch } from "../../plugins/execution/index.ts";
import { object, type Binding, type Context, type Json } from "../../plugins/contracts/model.ts";
import { expand, expandRequest, parseRequest } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";

const examples = join(import.meta.dirname, "../../examples");
const config = join(examples, "local.yaml");

test("三镜头预览标明各自的输入来源，不求键或执行；运行按项交付", async () => {
  const registry = await loadRegistry(config);
  const raw = await readDocument(join(examples, "shots.yaml"));
  assert(object(raw) && object(raw.variants));
  const variants = structuredClone(raw.variants);
  const before = { ...counts };
  const request = expandRequest(raw, registry);
  const preview = await executeBatch({ registry, request }, true);
  assert.deepEqual(counts, before);

  const rows = await executeBatch({ registry, request });
  assert.equal(preview.length, 3);
  assert.equal(rows.length, 3);
  assert.equal(counts.generate - before.generate, 3);
  for (const [id, duration] of [["wide", 5], ["close", 5], ["pull-back", 10]] as const) {
    const variant = variants[id];
    assert(object(variant) && typeof variant.prompt === "string");
    const task = preview.find(item => item.id === id);
    assert(task?.action === "video-a" && object(task.input));
    assert.equal(task.input.prompt, variant.prompt);
    assert.equal(task.input.duration, duration);
    const base = id === "pull-back" ? "/variants/pull-back" : "/run/$video-a";
    assert.equal(task.sources["/duration"], base + "/duration");
    assert.equal(task.sources["/prompt"], "/variants/" + id + "/prompt");
    assert.equal(task.sources["/media/0/from/$eagle"], "/run/$video-a/media/0/from/$eagle");
    const result = rows.find(item => item.id === id)?.result;
    assert.partialDeepStrictEqual(result, { duration, prompt: variant.prompt });
  }
});

function shot(source: string, via: Json = { "$image-host-a": {} }) {
  return { "$video-a": {
    prompt: "test", duration: 1, ratio: "16:9",
    media: [{ role: "reference_image", from: { $eagle: source }, via }],
  } };
}

test("预览只在回调位置接受空对象占位，不能提前传入上传实参", async () => {
  const registry = await loadRegistry(config);
  const preview = (run: Json) => executeBatch({ registry, request: expandRequest({ run }, registry) }, true);
  const before = { ...counts };
  await preview(shot("a"));
  await assert.rejects(preview(shot("a", {})), /media\/0\/via/);
  await assert.rejects(preview(shot("a", { "$image-host-a": "frame" })), /media\/0\/via/);
  await assert.rejects(preview({ "$image-host-a": {} }), /image-host-a.*schema/);
  assert.deepEqual(counts, before);
});

test("get 不取用备用槽位，也不能触发非只读动作", async () => {
  const registry = new Map(await loadRegistry(config));
  registry.set("pick", {
    version: "1", slots: ["/from", "/backup/*"],
    plugin: { default(input, ctx) {
      assert(object(input));
      return ctx.get(input.from);
    } },
  });
  const read = (from: Json) => {
    const run = { $pick: { from, backup: [{ $eagle: "unused" }, { "$image-host-a": "unused" }] } };
    return executeBatch({ registry, request: expandRequest({ run }, registry) });
  };
  const before = { ...counts };
  assert.deepEqual(await read("direct"), [{ id: "default", result: "direct" }]);
  await assert.rejects(read({ "$image-host-a": "forbidden" }), /只读/);
  assert.deepEqual(counts, before);
});

test("同一位置的首位等待者退出后，失败仍交付给其余等待者，临时资源只在失败时回收", { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers<Context>();
  const finish = Promise.withResolvers<never>();
  let starts = 0;
  const runtime = createRuntime(new Map<string, Binding>([["work", { version: "1", plugin: {
    default(_, ctx) {
      starts++;
      entered.resolve(ctx);
      return finish.promise;
    },
  } }]]));
  const task = { id: "one", action: "work", input: null, sources: {} };
  const stop = new AbortController();
  const first = runtime.run([task], "batch", stop.signal);
  const others = [runtime.run([task], "batch"), runtime.run([task], "batch")];
  const { signal, discardSignal } = await entered.promise;
  assert(discardSignal);
  stop.abort();
  await assert.rejects(first, /取消/);
  assert.equal(signal.aborted, false);
  assert.equal(discardSignal.aborted, false);
  finish.reject(new Error("工作失败"));
  await Promise.all(others.map(job => assert.rejects(job, /工作失败/)));
  assert.equal(discardSignal.aborted, true);
  assert.equal(starts, 1);
});

test("恢复后按项名重放原批；新批次独立生成，只复用同键的读取和上传", async () => {
  function jobs(rows: { id: string; result: Json }[], leftSource: string) {
    assert.equal(rows.length, 2);
    const byId = new Map<string, number>();
    for (const [id, source] of [["left", leftSource], ["right", "a"]]) {
      const result = rows.find(item => item.id === id)?.result;
      assert(object(result) && typeof result.job === "number");
      assert.deepEqual(result.media, [{ role: "reference_image", value: "offline://image-host-a/eagle/" + source }]);
      byId.set(id, result.job);
    }
    return byId;
  }

  const registry = await loadRegistry(config);
  const runtime = createRuntime(registry);
  const tasks = expand({ run: shot("a"), variants: { left: {}, right: {} } }, registry);
  const before = { ...counts };
  const effects = () => ({
    read: counts.read - before.read, upload: counts.upload - before.upload, generate: counts.generate - before.generate,
  });
  const first = jobs(await runtime.run(tasks, "original"), "a");
  assert.deepEqual(effects(), { read: 1, upload: 1, generate: 2 });

  const restored = createRuntime(registry, JSON.parse(JSON.stringify(runtime.snapshot())));
  const explicit = [{ id: "right", run: shot("a") }, { id: "left", run: shot("a") }];
  const reversed = expand(parseRequest(JSON.stringify({ tasks: explicit }), "json"), registry);
  assert.deepEqual(jobs(await restored.run(reversed, "original"), "a"), first);

  const next = expand({ tasks: [explicit[0], { id: "left", run: shot("b") }] }, registry);
  await assert.rejects(restored.run(next, "original"), /原位置/);
  assert.deepEqual(effects(), { read: 1, upload: 1, generate: 2 });

  const second = jobs(await restored.run(next, "new"), "b");
  assert.deepEqual(effects(), { read: 2, upload: 2, generate: 4 });
  assert.equal(new Set([...first.values(), ...second.values()]).size, 4);
});
