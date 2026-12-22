// node workflows/host-usage.ts：从托管入口交叉验证映射、调额和重启接回。
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-host-usage-"));
const file = (name: string) => join(lab.path, name);
process.env.JR_HOME = file("home");
const config = file("service.yaml");
const schedule = { resources: { render: { gpu: 1, memory: 2 } }, map: { gpu: "render" } };
await writeFile(file("jr.yaml"), "plugins: {lib: ./lib.yaml}");
await writeFile(file("lib.yaml"), JSON.stringify({
  version: "1.0.0", limits: { gpu: 1, memory: 2 },
  plugins: { unit: { module: "./unit.mjs", uses: { gpu: 1 } } },
  exports: { actions: { composite: "./composite.yaml" } },
}));
await writeFile(file("unit.mjs"), 'export default () => "ran";');
await writeFile(file("composite.yaml"), JSON.stringify({ schedule, run: { $unit: null } }));
await writeFile(config, JSON.stringify({
  state: "state.json", log: "service.log",
  init: {
    limits: { gpu: 1, memory: 2, cpu: 1 },
    plugins: {
      render: { module: "./job.mjs", uses: { cpu: 1 } },
      other: { module: "./job.mjs#other", uses: { memory: 1 } },
      composite: { project: "./jr.yaml", alias: "lib", action: "composite" },
    },
  },
}));
await writeFile(file("job.mjs"), `
  import { appendFileSync } from "node:fs";
  const record = text => appendFileSync(new URL("calls", import.meta.url), text + ";");
  export default async (id, ctx) => {
    record("start:" + id);
    await ctx.save(id);
    return resume(id, ctx);
  };
  export async function resume(id, ctx) {
    const requestId = "usage-" + id;
    try {
      await ctx.requestUsage({cpu: 1, gpu: 1}, {id: requestId, timeoutMs: 60000});
    } catch (error) {
      if (error.code === "cancelled" || error.code === "exceeded") return error.code;
      throw error;
    }
    record("grant:" + id);
    return ctx.cancelUsage(requestId);
  }
  export const other = () => "ok";
`);

let host = await openHost(config);
async function waiting(id: string) {
  const signal = AbortSignal.timeout(5000);
  for (;;) {
    const state = await host.manage("inspect", {});
    assert("usage" in state);
    const row = state.items.find(r => r.batchId === id && r.request?.requestId === "usage-" + id);
    if (row?.request?.status === "paused") {
      assert.deepEqual(state.usage, { gpu: 0, memory: 0, cpu: 1 });
      assert(row.reasons.some(reason => reason.name === "memory" && reason.paused));
      assert.equal(typeof row.request.deadline, "number");
      return row.request.deadline;
    }
    await delay(5, undefined, { signal });
  }
}

async function result(id: string, expected: string) {
  const signal = AbortSignal.timeout(5000);
  for (;;) {
    const batch = await host.query(id);
    if (batch.status !== "running" && batch.status !== "queued") {
      assert.partialDeepStrictEqual(batch, { status: "done", items: [{ result: expected }] });
      return;
    }
    await delay(5, undefined, { signal });
  }
}

try {
  await host.manage("pause-limit", { name: "memory" });
  const original = await host.submit("withdraw", { run: { $render: "withdraw" }, schedule });
  await waiting("withdraw");
  // 已持有 CPU、正在等显存：可以调下一次申请的次序，不能靠插队把现有占用锁在后面。
  const held = await host.submitHeld("later", { run: { $other: null } });
  const current = await host.manage("inspect", {});
  assert("queue" in current);
  const { revision, entries: [first, second] } = current.queue;
  assert(first.ref?.kind === "usage" && second.ref?.kind === "start");
  const move = [{ target: first.ref, after: second.ref }];
  const prior = await host.query(original.id);
  await assert.rejects(host.manage("activate", {
    batchId: held.id, submissionId: held.submissionId, revision, move,
    pause: { batchId: original.id, submissionId: original.submissionId, items: ["default"] },
  }), { statusCode: 409 });
  assert.deepEqual(await host.query(original.id), prior);
  assert.deepEqual(await host.query(held.id), held);
  assert.deepEqual(await host.manage("inspect", {}), current);
  await host.manage("reorder", { revision, move });
  await host.control("later", "stop");
  // 提交号不是申请号。撤销等待不取消业务，插件仍能返回自己的结果。
  assert.deepEqual(await host.manage("cancel-usage", { id: "withdraw" }), { id: "withdraw", status: "missing" });
  assert.deepEqual(await host.manage("cancel-usage", { id: "usage-withdraw" }),
    { id: "usage-withdraw", status: "cancelled" });
  await result("withdraw", "cancelled");

  await host.submit("reconnect", { run: { $render: "reconnect" }, schedule });
  const deadline = await waiting("reconnect");
  await host.close();
  host = await openHost(config);
  assert.equal(await waiting("reconnect"), deadline, "原申请接回不重新起算超时");
  await host.manage("resume-limit", { name: "memory" });
  await result("reconnect", "granted");
  assert.equal(await readFile(file("calls"), "utf8"), "start:withdraw;start:reconnect;grant:reconnect;");
  await host.manage("pause-limit", { name: "memory" });
  await host.submit("parent", { run: { $composite: {} } });
  const signal = AbortSignal.timeout(5000);
  let child: string;
  for (;;) {
    const info = await host.manage("inspect", {});
    assert("usage" in info);
    const row = info.items.find(r => r.reasons.some(reason => reason.name === "memory" && reason.paused));
    if (row) { child = row.batchId; break; }
    await delay(5, undefined, { signal });
  }
  assert.notEqual(child, "parent");
  await host.control("parent", "pause");
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "memory" });
  const info = await host.manage("inspect", {});
  assert("usage" in info);
  assert.equal(info.items.find(r => r.batchId === child)?.status, "paused");
  assert.equal((await host.query("parent")).status, "paused");
  await host.control("parent", "resume");
  await result("parent", "ran");
  await assert.rejects(host.submit(child, { run: { $other: null }, schedule }), { statusCode: 409 });
  await assert.rejects(host.query(child), { statusCode: 404 });
  await host.manage("set-limit", { name: "memory", value: 0 });
  await assert.rejects(host.submit("over", { run: { $other: null } }), { statusCode: 400 });
  await assert.rejects(host.query("over"), { statusCode: 404 });
} finally {
  await host.close();
}
