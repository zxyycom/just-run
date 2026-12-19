// node workflows/generate-queue.ts。两种生成动作共用真实队列，渠道只记账，不发 HTTP。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { run as cli } from "../plugins/generate/cli.ts";
import { createAction } from "../plugins/generate/action.ts";
import { createGenerate } from "../plugins/generate/generate.ts";
import type { Provider } from "../plugins/generate/provider.ts";
import type { Binding, Task } from "../src/model.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-generate-queue-"));
process.env.JR_GENERATE_ROOT = lab.path;
const network = mock.method(globalThis, "fetch", async () => { throw new Error("禁止外发"); });
const posts: string[] = [];
const queries: string[] = [];
const data = Buffer.from("fixture");
const digest = hash("sha256", data);
const provider: Provider = {
  async profiles() { return []; },
  async open() {
    return {
      version: digest, dependencies: ["account"],
      async plan() {
        return { preview: {}, async submit(_, order, save) {
          order.state = "unknown";
          await save();
          posts.push(order.model);
          if (order.model === "async") {
            order.state = "running";
            order.taskId = "original";
          }
          return undefined;
        } };
      },
      async query(_, order) {
        queries.push(String(order.taskId));
        if (queries.length === 1) throw new Error("离线中断");
        return [{ ref: digest, async read() { return { data, extension: "txt" }; } }];
      },
    };
  },
};
let authorized = true;
const registry = new Map<string, Binding>([
  ["channel", { version: "1", plugin: createAction(provider) }],
  ["site", createGenerate({
    version: "1", root: lab.path, origin: "http://127.0.0.1:1", model: "fixture", maxMedia: 0,
    authorize: () => authorized, inFlight: { jobs: 1 },
    module: {
      async submit() { posts.push("site"); return { kind: "rejected" }; },
      async query() { throw new Error("不应查单"); },
    },
  })],
]);
const limits = { submit: 1, jobs: 1 };
let queue = createScheduler(limits);
let host = createRuntime(registry, [], queue);
async function restart() {
  await host.drain();
  queue = createScheduler(limits, queue.snapshot());
  host = createRuntime(registry, host.snapshot(), queue);
}
function run(batch: string, signal?: AbortSignal) {
  const task: Task = {
    id: "one", sources: {}, action: batch === "revoke" ? "site" : "channel",
    input: batch === "revoke" ? { prompt: "fixture" } : { profile: "demo", model: batch },
  };
  return host.run([task], batch, signal);
}
async function until(check: () => boolean) {
  const signal = AbortSignal.timeout(5000);
  while (!check()) await delay(5, undefined, { signal });
}
async function queued(batch: string) {
  const find = () => queue.usageRequests().find(row => row.batchId === batch && row.status === "paused");
  await until(() => !!find());
  return find()!.requestId;
}

queue.pauseLimit("submit", true);
const withdrawn = assert.rejects(run("cancel"), /已撤销/);
assert.equal(queue.cancelUsage(await queued("cancel")), "cancelled");
await withdrawn;
assert.equal(host.status("cancel", "one"), "failed");
const revoked = assert.rejects(run("revoke"), /授权已撤回/);
await queued("revoke");
authorized = false;
queue.pauseLimit("submit", false);
await revoked;
assert.deepEqual(queue.usage(), { submit: 0, jobs: 0 });
assert.deepEqual(posts, []);

// 关停保留申请。接回后才停发，获配必须归还，恢复后仅发一次。
queue.pauseLimit("submit", true);
const stop = new AbortController();
const interrupted = assert.rejects(run("async", stop.signal));
const request = await queued("async");
stop.abort("shutdown");
await interrupted;
await restart();
const pending = assert.rejects(run("async"), /无法核实原单/);
await setImmediate();
assert.equal(await queued("async"), request);
host.faults.access.observe("account", "account-unpaid");
queue.pauseLimit("submit", false);
await until(() => queue.usageRequests().some(row => row.requestId === request && row.status === "granted")
  && queue.usage().submit === 0);
assert.deepEqual(posts, []);
await host.faults.restore("account");
await pending;
assert.deepEqual(posts, ["async"]);
assert.equal(queue.usage().submit, 0);
await restart();
assert.partialDeepStrictEqual(await run("async"), [{ result: { files: [{ sha256: digest }] } }]);
assert.deepEqual(queries, ["original", "original"]);
await assert.rejects(run("unknown"), /受理或同步交付未确认/);
await restart();
await assert.rejects(run("unknown"), /禁止重发/);
assert.deepEqual(posts, ["async", "unknown"]);

// 一项失败时，另一项在收到中止后仍要保存最终状态；未派发项不可进入渠道。
const requestFile = join(lab.path, "batch.json");
const started = Promise.withResolvers<void>();
const trace: string[] = [];
await writeFile(requestFile, JSON.stringify({
  tasks: ["hold", "break", "late"].map(id => ({ id, run: { $demo: { model: id } } })),
  schedule: { limits: { demo: 2 } },
}));
await assert.rejects(cli(["submit", requestFile, "--output", join(lab.path, "out")], {
  ...provider,
  async open(profile, model) {
    const channel = await provider.open(profile, model);
    return { ...channel, async plan() {
      return { preview: {}, async submit(ctx, order, save) {
        trace.push(model);
        if (model === "break") {
          await started.promise;
          throw new Error("fixture failure");
        }
        if (model === "hold") {
          started.resolve();
          await until(() => ctx.signal.aborted);
          order.state = "failed";
          await save();
          trace.push("saved");
        }
        return undefined;
      } };
    } };
  },
}), /fixture failure/);
assert.deepEqual(trace.slice(0, 2).sort(), ["break", "hold"]);
assert.deepEqual(trace.slice(2), ["saved"]);
assert.equal(network.mock.callCount(), 0);
mock.restoreAll();
console.log("撤销、排队撤权、原号接回、获配前停发、原单续查和受理不明不重发通过；外部请求 0。");
