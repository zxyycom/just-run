import assert from "node:assert/strict";
import { copyFile, readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";
import { inspect, inspectUntil, type Inspection } from "./support/host.ts";

const schedule = { resources: { render: { gpu: 1, memory: 2 } }, map: { gpu: "render" } };

async function scenario(t: TestContext) {
  const { file, put, open } = await hostFixture(t);
  await put("jr.yaml", "plugins: {lib: ./lib.yaml}");
  await put("lib.yaml", {
    version: "1.0.0", limits: { gpu: 1, memory: 2 },
    plugins: { unit: { module: "./job.mjs#unit", uses: { gpu: 1 } } },
    exports: { actions: { composite: "./composite.yaml" } },
  });
  await put("composite.yaml", { schedule, run: { $unit: null } });
  await put("host.json", {
    state: "state.json", log: "service.log",
    init: {
      limits: { gpu: 1, memory: 2, cpu: 1 },
      plugins: {
        render: { module: "./job.mjs", uses: { cpu: 1 } },
        other: { module: "./job.mjs#other", uses: { memory: 1 } },
        composite: { manifest: "./jr.yaml", alias: "lib", action: "composite" },
      },
    },
  });
  await copyFile(new URL("./support/host-usage.mjs", import.meta.url), file("job.mjs"));

  return { open, file };
}

async function waiting(host: Host, id: string) {
  const paused = (row: Inspection["items"][number]) =>
    row.batchId === id && row.request?.requestId === "usage-" + id && row.request.status === "paused";
  const state = await inspectUntil(host, s => s.items.some(paused));
  assert.deepEqual(state.usage, { gpu: 0, memory: 0, cpu: 1 });
  const row = state.items.find(paused);
  assert(row && row.reasons.some(reason => reason.name === "memory" && reason.paused));
  assert(typeof row.request?.deadline === "number");
  return row.request.deadline;
}

async function result(host: Host, id: string, expected: string) {
  assert.partialDeepStrictEqual(await waitForReceipt(host, id), { status: "done", items: [{ result: expected }] });
}

test("映射后持有 CPU 等显存：拒绝插队，仍可改序并按申请号撤销等待", async t => {
  const { open, file } = await scenario(t);
  const host = await open();
  await host.manage("pause-limit", { name: "memory" });
  const original = await host.submit("withdraw", { run: { $render: "withdraw" }, schedule });
  await waiting(host, "withdraw");
  // 已持有 CPU、正在等显存：可以调下一次申请的次序，不能靠插队把现有占用锁在后面。
  const held = await host.submitHeld("later", { run: { $other: null } });
  const current = await inspect(host);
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
  assert.deepEqual(await inspect(host), current);
  const moved = await host.manage("reorder", { revision, move });
  assert("queue" in moved);
  assert.deepEqual(moved.queue.entries.map(row => row.ref), [second.ref, first.ref]);
  await host.control("later", "stop");
  // 提交号不是申请号。撤销等待不取消业务，插件仍能返回自己的结果。
  assert.deepEqual(await host.manage("cancel-usage", { id: "withdraw" }), { id: "withdraw", status: "missing" });
  assert.deepEqual(await host.manage("cancel-usage", { id: "usage-withdraw" }),
    { id: "usage-withdraw", status: "cancelled" });
  await result(host, "withdraw", "cancelled");
  assert.equal(await readFile(file("calls"), "utf8"), "start:withdraw;");
});

test("重启按原申请接回映射额度，不重发业务也不重置截止时间", async t => {
  const { open, file } = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "memory" });
  await host.submit("reconnect", { run: { $render: "reconnect" }, schedule });
  const deadline = await waiting(host, "reconnect");
  host = await open();
  assert.equal(await waiting(host, "reconnect"), deadline, "原申请接回不重新起算超时");
  await host.manage("resume-limit", { name: "memory" });
  await result(host, "reconnect", "granted");
  assert.equal(await readFile(file("calls"), "utf8"), "start:reconnect;grant:reconnect;");
});

test("重启后组合子批随父项暂停和恢复，内部批号不能作为普通提交复用", async t => {
  const { open } = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "memory" });
  await host.submit("parent", { run: { $composite: {} } });
  const blocked = (row: Inspection["items"][number]) =>
    row.reasons.some(reason => reason.name === "memory" && reason.paused);
  const before = await inspectUntil(host, state => state.items.some(blocked));
  const child = before.items.find(blocked)?.batchId;
  assert(child);
  assert.notEqual(child, "parent");
  await host.control("parent", "pause");
  host = await open();
  await host.manage("resume-limit", { name: "memory" });
  const info = await inspect(host);
  assert.equal(info.items.find(r => r.batchId === child)?.status, "paused");
  assert.equal((await host.query("parent")).status, "paused");
  await host.control("parent", "resume");
  await result(host, "parent", "ran");
  await assert.rejects(host.submit(child, { run: { $other: null }, schedule }), { statusCode: 409 });
  await assert.rejects(host.query(child), { statusCode: 404 });
});

test("初次需求因降额超限，拒绝接管且不留下回执", async t => {
  const { open } = await scenario(t);
  const host = await open();
  await host.manage("set-limit", { name: "memory", value: 0 });
  await assert.rejects(host.submit("over", { run: { $other: null } }), { statusCode: 400 });
  await assert.rejects(host.query("over"), { statusCode: 404 });
});
