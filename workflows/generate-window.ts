// node workflows/generate-window.ts：真实 JR 申请、快照与收片；渠道只等本机信号。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createAction } from "../plugins/generate/action.ts";
import type { Provider } from "../plugins/generate/provider.ts";
import { object } from "../src/model.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-generate-window-"));
process.env.JR_GENERATE_ROOT = dir.path;
const limits = { submit: 2, inFlight: 2, notStarted: 1 };
const uploads: string[] = [], posts: string[] = [];
const running = new Set<string>(), finished = new Set<string>();
let ready = false, collect = false;
async function until(condition: () => boolean, signal = AbortSignal.timeout(5000)) {
  while (!condition()) await delay(5, undefined, { signal });
}
const provider: Provider = {
  async profiles() { return []; },
  async open(_, model) {
    return {
      version: hash("sha256", model), dependencies: [],
      dispatch: { mode: "single", async reconcile() { assert.fail(); }, async withdraw() { assert.fail(); } },
      async plan(_input, _root, _preview, prepared) {
        return { preview: {}, async submit(ctx, order, save) {
          if (prepared === undefined) {
            uploads.push(model);
            if (model === "B1") await until(() => ready, ctx.signal);
          } else assert.equal(prepared, model);
          order.state = "unknown";
          await save(model);
          posts.push(model);
          order.taskId = model;
          order.state = "running";
          return undefined;
        } };
      },
      async query(ctx, order, started) {
        if (started) {
          await until(() => running.has(model) || finished.has(model), ctx.signal);
          if (running.has(model)) await started();
        }
        await until(() => finished.has(model), ctx.signal);
        if (model === "B1") {
          order.state = "failed";
          return;
        }
        return [{ ref: hash("sha256", model), async read() {
          await until(() => collect, ctx.signal);
          return { data: Buffer.from(model), extension: "txt" };
        } }];
      },
    };
  },
};
const registry = new Map([["generate", { version: "1", uses: { submit: 1 }, plugin: createAction(provider) }]]);
let queue = createScheduler(limits);
let host = createRuntime(registry, [], queue);
const run = (model: string, signal: AbortSignal) => host.run([
  { id: model, action: "generate", input: { model, profile: "local" }, sources: {} },
], model[0], signal);
const stop = new AbortController();
const pending = (model: string) => assert.rejects(run(model, stop.signal), /已取消等待/);
const waiting = () => queue.usageRequests().find(r => r.batchId === "B" && r.status === "pending");
const jobs = [pending("B1")];
try {
  await until(() => uploads.includes("B1"));
  assert.deepEqual(queue.usage(), { submit: 1, inFlight: 0, notStarted: 0 });
  jobs.push(pending("A1"));
  await until(() => posts.includes("A1"));
  jobs.push(pending("A2"));
  await until(() => queue.usageRequests().some(r => r.batchId === "A" && r.status === "pending"));
  assert.deepEqual(posts, ["A1"]);
  running.add("A1");
  await until(() => posts.includes("A2"));
  ready = true;
  await until(() => !!waiting());
  assert.deepEqual(queue.usage(), { submit: 0, inFlight: 2, notStarted: 1 });
} finally {
  stop.abort("shutdown");
  await host.drain();
  await Promise.all(jobs);
}
const request = waiting()?.requestId;
assert.ok(request);
const snapshot = host.snapshot();
queue = createScheduler(limits, queue.snapshot());
host = createRuntime(registry, snapshot, queue);
const shutdown = new AbortController();
const lifetime = AbortSignal.any([shutdown.signal, AbortSignal.timeout(5000)]);
const rejected = assert.rejects(run("B1", lifetime), /原单生成失败/);
const old = Promise.all([run("A2", lifetime), run("A1", lifetime)]);
// 先挂好接收方，避免中途的检查失败后留下未处理的拒绝或仍在写文件的动作。
const settled = Promise.allSettled([rejected, old]);
try {
  finished.add("A1");
  await until(() => queue.usage().inFlight === 1);
  assert.equal(waiting()?.requestId, request);
  assert.deepEqual(posts, ["A1", "A2"]);
  running.add("A2");
  await until(() => posts.length === 3);
  assert.deepEqual(posts, ["A1", "A2", "B1"]);
  assert.deepEqual(uploads, ["B1", "A1", "A2"]);
  finished.add("A2");
  finished.add("B1");
  await rejected;
  await until(() => queue.usage().inFlight === 0);
  assert.deepEqual(queue.usage(), { submit: 0, inFlight: 0, notStarted: 0 });
  collect = true;
  for (const [row] of await old) assert.deepEqual(row.result, { files: [{ sha256: hash("sha256", row.id), size: 2 }] });
} finally {
  shutdown.abort("shutdown");
  await settled;
  await host.drain();
}
const reports = host.snapshot();
for (const id of ["A1", "A2", "B1"]) {
  const record = reports.find(item => Object.hasOwn(item.positions, JSON.stringify([id[0], id])));
  assert.ok(record);
  const report = record.report;
  assert.ok(object(report) && object(record.progress));
  assert.equal(report.id, id);
  assert.equal(record.progress.id, id);
  assert.ok(report.attempt && report.attempt === record.progress.attempt);
  assert.equal(report.stage, id === "B1" ? "failed" : "collecting");
}
console.log("补件让行、开跑补位、反序重开接回原申请、终态先归还再取件、成败均保留原号通过。");
