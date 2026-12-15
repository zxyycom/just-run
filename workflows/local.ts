// 在 Just Run 仓根目录手动运行：node workflows/local.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { counts } from "../examples/plugins/counts.mjs";
import { preflight } from "../src/bindings.ts";
import { loadRegistry } from "../src/config.ts";
import { object } from "../src/model.ts";
import { expand, parseRequest } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";

const examples = join(import.meta.dirname, "../examples");
const registry = await loadRegistry(join(examples, "local.yaml"));
const yaml = await readFile(join(examples, "shots.yaml"), "utf8");
const tasks = expand(parseRequest(yaml, "yaml"), registry);
preflight(tasks, registry);
assert.deepEqual(counts, { eagleKey: 0, uploadKey: 0, read: 0, upload: 0, generate: 0 }, "展开和预检不能调用插件");

const shots = new Map([
  ["wide", { duration: 5, prompt: "远景，人物走向窗边" }],
  ["close", { duration: 5, prompt: "近景，人物侧脸映在玻璃上" }],
  ["pull-back", { duration: 10, prompt: "中景，镜头缓慢拉远露出整扇窗" }],
]);
assert.equal(tasks.length, shots.size, "只应展开三个镜头");
for (const [id, shot] of shots) {
  const task = tasks.find(item => item.id === id);
  assert(task?.action === "video-a" && object(task.input), id + " 缺少 video-a 输入");
  assert.equal(task.input.duration, shot.duration, id + " 展开时长有误");
  const base = id === "pull-back" ? "/variants/pull-back" : "/run/$video-a";
  assert.equal(task.sources["/duration"], base + "/duration", id + " 时长来源有误");
  assert.equal(task.sources["/prompt"], "/variants/" + id + "/prompt", id + " 提示词来源有误");
  assert.equal(task.sources["/media/0/from/$eagle"], "/run/$video-a/media/0/from/$eagle", id + " 素材来源有误");
  console.log(id, task.input.duration, "秒，来自", task.sources["/duration"]);
}
console.log("预检", counts);

async function batch(runtime: ReturnType<typeof createRuntime>, batchId: string) {
  const rows = await runtime.run(tasks, batchId);
  assert.equal(rows.length, shots.size, batchId + " 结果数量有误");
  const jobs = new Map<string, number>();
  for (const { id, result } of rows) {
    const shot = shots.get(id);
    assert(shot && object(result) && typeof result.job === "number", id + " 缺少镜头或任务号");
    assert.deepEqual(result, {
      job: result.job, ...shot, ratio: "16:9",
      media: [{ role: "reference_image", value: "offline://image-host-a/eagle/ABC123" }],
    }, id + " 生成结果与镜头或素材不符");
    jobs.set(id, result.job);
  }
  assert.equal(jobs.size, shots.size, batchId + " 镜头名重复");
  return jobs;
}

const runtime = createRuntime(registry);
const first = await batch(runtime, "one");
assert.equal(new Set(first.values()).size, 3, "首批三镜头必须独立生成");
assert.deepEqual(counts, { eagleKey: 3, uploadKey: 3, read: 1, upload: 1, generate: 3 }, "首批读传应各一次");
console.log("首批", first, counts);

const before = { ...counts };
const restored = createRuntime(registry, parseRequest(JSON.stringify(runtime.snapshot()), "json"));
assert.deepEqual(await batch(restored, "one"), first, "原位置应返回原任务号");
assert.deepEqual(counts, before, "原位置恢复不能重新求键或执行");
console.log("JSON 恢复原批次", counts);

const second = await batch(restored, "two");
assert.equal(new Set([...first.values(), ...second.values()]).size, 6, "跨批次不能合并生成");
assert.deepEqual(counts, { eagleKey: 6, uploadKey: 6, read: 1, upload: 1, generate: 6 }, "新批次应重新求键并复用读传结果");
console.log("新批次", second, counts);
