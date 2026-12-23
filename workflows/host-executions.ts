// node workflows/host-executions.ts：真实宿主、独占临时状态，按实际进入插件的输入核对派发。
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import { runs } from "./support/reorder/trace.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-executions-"));
process.env.JR_HOME = join(dir.path, "home");
const job = (id: string) => ({ id, run: { $job: id } });

async function scenario(name: string) {
  const config = join(dir.path, name + ".json");
  const run = join(import.meta.dirname, "support/reorder/jobs.ts") + "#run";
  await writeFile(config, JSON.stringify({
    state: name + ".state", log: name + ".events",
    init: { limits: { gpu: 1, device: 1, aux: 1 }, plugins: {
      job: { module: run, uses: { gpu: 1 } },
      main: { module: run, uses: { gpu: 1, device: 1 } },
      report: { module: run, uses: { aux: 1 } },
      shared: { module: join(import.meta.dirname, "support/reorder/shared.ts"), uses: { gpu: 1 } },
    } },
  }));
  runs.length = 0;
  let host = await openHost(config);
  async function inspect() {
    const state = await host.manage("inspect", {});
    assert("queue" in state);
    return state;
  }
  async function until(ready: () => Promise<boolean>) {
    const signal = AbortSignal.timeout(5000);
    while (!await ready()) await delay(5, undefined, { signal });
  }
  return {
    host, inspect, until,
    async restart() {
      await host.close();
      host = await openHost(config);
      return host;
    },
    [Symbol.asyncDispose]: () => host.close(),
  };
}

await test("重跑保留归属，缺少前置整组拒绝，清理中间单、复用提交号和重放不串单", async () => {
  await using lab = await scenario("identity");
  let { host, until } = lab;
  const plan = { tasks: [job("prepare"), job("main")], schedule: { relations: { main: { dependsOn: ["prepare"] } } } };
  const original = await host.submit("A", plan);
  const other = await host.submit("B", { tasks: [job("main")] });
  const [prep, main] = original.items;
  const b = other.items[0];
  assert.equal(new Set([prep.taskId, main.taskId, b.taskId]).size, 3);
  await until(async () => (await host.query("B")).status === "done" && (await host.query("A")).status === "done");
  // 先给一份可独立重跑的选择，再让另一单缺前置；成功时交错两单，不能按原单分组返回。
  const rerun = { id: "again", op: "rerun", executionIds: [main.executionId, b.executionId, prep.executionId] };
  await assert.rejects(host.controlExecutions({ ...rerun, executionIds: [b.executionId, main.executionId] }),
    { statusCode: 409, message: /prepare/ });
  assert.equal((await host.list(0, 10)).total, 2);
  const next = await host.controlExecutions(rerun);
  assert.deepEqual(next.items.map(i => i.taskId), [main.taskId, b.taskId, prep.taskId]);
  const [newMain, newB, newPrep] = next.items;
  assert.equal(newMain.batchId, newPrep.batchId);
  assert.notEqual(newMain.batchId, newB.batchId);
  const selected = next.items.map(i => i.executionId);
  assert(selected.every(id => !rerun.executionIds.includes(id)));
  await until(async () => {
    const { items } = await host.queryExecutions(selected);
    assert.deepEqual(items.map(i => i.executionId), selected);
    return items.every(i => i.status === "done");
  });
  host = await lab.restart();
  assert.deepEqual((await host.controlExecutions(rerun)).items.map(i => i.executionId), selected);
  assert.deepEqual(runs.toSorted(), ["main", "main", "main", "main", "prepare", "prepare"]);
  const third = (await host.controlExecutions({ id: "once-more", op: "rerun", executionIds: [newB.executionId] })).items[0];
  await until(async () => (await host.query(third.batchId)).status === "done");
  await host.control(newB.batchId, "cleanup");
  await assert.rejects(host.controlExecutions(rerun), { statusCode: 410 });
  await host.control("B", "cleanup");
  const replacement = await host.submit("B", { tasks: [job("main")] });
  assert.notEqual(replacement.items[0].taskId, b.taskId);
  await until(async () => (await host.query("B")).status === "done");
  host = await lab.restart();
  assert.partialDeepStrictEqual(await host.queryControl("once-more"), {
    items: [{ taskId: b.taskId, executionId: third.executionId, status: "done" }],
  });
  await assert.rejects(host.queryControl(rerun.id), { statusCode: 404 });
  await assert.rejects(host.queryExecutions([b.executionId]), { statusCode: 404 });
  assert.deepEqual(runs.slice(6), ["main", "main"]);
});

await test("跨提交控制：拒绝不改变其他项，单独恢复、重放和共同停止按原选择生效", async () => {
  await using lab = await scenario("selection");
  let { host, until, inspect } = lab;
  await host.manage("pause-limit", { name: "gpu" });
  const a = await host.submit("A", {
    tasks: [job("parent"), job("child"), job("other")],
    schedule: { relations: { child: { dependsOn: ["parent"] } } },
  });
  const b = await host.submit("B", { tasks: [job("second")] });
  const [parent, child, other] = a.items.map(i => i.executionId);
  const second = b.items[0].executionId;
  await until(async () => (await inspect()).items.length === 3);
  const pause = { id: "freeze", op: "pause", executionIds: [second, parent] };
  const { queue } = await inspect();
  await assert.rejects(host.controlExecutions({ ...pause, executionIds: [second, "missing"] }), { statusCode: 404 });
  assert.deepEqual((await inspect()).queue, queue);
  assert.equal((await host.query("B")).items[0].status, "queued");
  const paused = await host.controlExecutions(pause);
  assert.deepEqual(paused.items.map(i => [i.executionId, i.status]), [[second, "paused"], [parent, "paused"]]);
  await host.controlExecutions({ id: "thaw", op: "resume", executionIds: [second] });
  host = await lab.restart();
  await assert.rejects(host.controlExecutions({ ...pause, op: "resume" }), { statusCode: 409 });
  await assert.rejects(host.controlExecutions({ ...pause, executionIds: [parent, second] }), { statusCode: 409 });
  const replay = await host.controlExecutions(pause);
  assert.deepEqual(replay.items.map(i => [i.executionId, i.status]), [[second, "queued"], [parent, "paused"]]);
  assert.equal((await host.queryExecutions([other])).items[0].status, "queued");
  await host.controlExecutions({ id: "stop", op: "stop", executionIds: [parent, child] });
  await host.manage("resume-limit", { name: "gpu" });
  await until(async () => (await host.query("B")).status === "done" && (await host.query("A")).status === "cancelled");
  assert.deepEqual((await host.queryControl("stop")).items.map(i => [i.executionId, i.status]),
    [[parent, "cancelled"], [child, "cancelled"]]);
  assert.deepEqual(runs, ["other", "second"]);
  await host.control("B", "cleanup");
  await assert.rejects(host.queryControl(pause.id), { statusCode: 404 });
});

await test("插队只等指定计算：缺资源不抢跑，报告仍排队时回接，不解除手动暂停", async () => {
  await using lab = await scenario("hold");
  let { host, until, inspect } = lab;
  for (const name of ["gpu", "device", "aux"]) await host.manage("pause-limit", { name });
  const a = await host.submit("A", { tasks: [job("old")] });
  const b = await host.submit("B", { tasks: [job("manual")] });
  const next = await host.submitHeld("N", {
    tasks: [{ id: "main", run: { $main: "main" } }, { id: "report", run: { $report: "report" } }],
    schedule: { relations: { report: { observes: ["main"] } } },
  });
  const manual = b.items[0].executionId;
  await until(async () => (await inspect()).items.length === 2);
  const old = a.items[0].executionId;
  const executionIds = [old, manual];
  const { queue } = await inspect();
  const activate = {
    batchId: "N", submissionId: next.submissionId, revision: queue.revision,
    hold: { executionIds, until: [next.items[0].executionId] },
  };
  await assert.rejects(host.manage("activate", { ...activate, hold: { executionIds: [old], until: [manual] } }),
    { statusCode: 409 });
  assert.deepEqual(await host.query("N"), next);
  assert.equal((await host.query("A")).status, "queued");
  assert.partialDeepStrictEqual(await host.manage("activate", activate), {
    activation: { hold: { ...activate.hold, status: "waiting" } },
  });
  assert.deepEqual((await inspect()).queue.entries.map(row => row.ref), queue.entries.map(row => row.ref));
  await host.controlExecutions({ id: "manual", op: "pause", executionIds: [manual] });
  host = await lab.restart();
  await host.manage("resume-limit", { name: "gpu" });
  const waiting = await host.queryExecutions(executionIds);
  assert.deepEqual(waiting.items.map(i => [i.executionId, i.status, i.pausedBy]),
    [[old, "paused", ["N"]], [manual, "paused", ["N"]]]);
  await host.manage("resume-limit", { name: "device" });
  await until(async () => (await host.query("A")).status === "done");
  assert.deepEqual(runs, ["main", "old"]);
  assert.partialDeepStrictEqual(await host.manage("activate", activate), { activation: { hold: { status: "released" } } });
  host = await lab.restart();
  assert.equal((await host.query("B")).status, "paused");
  await host.controlExecutions({ id: "release", op: "resume", executionIds: [manual] });
  await until(async () => (await host.query("B")).status === "done");
  await host.manage("resume-limit", { name: "aux" });
  await until(async () => (await host.query("N")).status === "done");
  assert.deepEqual(runs, ["main", "old", "manual", "report"]);
});

await test("首个等待者退出后，移动仍有效的共享申请，不改用剩余等待者的绑定", async () => {
  await using lab = await scenario("share");
  let { host, until, inspect } = lab;
  await host.manage("pause-limit", { name: "gpu" });
  const a = await host.submit("A", { run: { $shared: "X1" } });
  await host.submit("M", { tasks: [job("middle")] });
  const b = await host.submit("B", { run: { $shared: "X2" } });
  assert.notEqual(a.items[0].taskId, b.items[0].taskId);
  await until(async () => (await inspect()).queue.entries.length === 2);
  await host.controlExecutions({ id: "detach", op: "stop", executionIds: [a.items[0].executionId] });
  await until(async () => (await host.query("A")).items[0].status === "cancelled");
  host = await lab.restart();
  const { revision, entries } = (await inspect()).queue;
  const [target, after] = entries.map(row => row.ref);
  assert(target && after);
  assert.equal(target.batchId, "A");
  const move = [{ target, after }];
  await assert.rejects(host.manage("reorder", { revision, move }), { statusCode: 409 });
  await assert.rejects(host.manage("reorder", { revision, move, queueVersion: 1 }), { statusCode: 400 });
  await host.manage("reorder", { revision, move, queueVersion: 2 });
  await host.manage("resume-limit", { name: "gpu" });
  await until(async () => (await host.query("B")).status === "done");
  assert.deepEqual(runs, ["middle", "X1"]);
  assert.partialDeepStrictEqual(await host.query("B"), { items: [{ result: "X1" }] });
});
