import assert from "node:assert/strict";
import { test } from "node:test";
import { idleGuard } from "../../plugins/just-run/service/host/host.ts";
import { failures, hold, starts, waitFor } from "../support/trace.ts";
import { blocked, fanout, prepareHost, receipt, settled, statuses, tasks, type Host } from "./host.ts";

async function stopRunning(host: Host, scope: "one" | "all") {
  const confirm = hold("cancel:ticket-stop");
  await host.submit("batch", fanout("stop"));
  await waitFor("stop");
  await host.control("batch", "stop", scope === "all" ? undefined : "stop");
  await waitFor("cancel:ticket-stop");
  if (scope === "one") {
    const pending = statuses(await host.query("batch"));
    assert.equal(pending.must, "queued");
    assert.equal(pending.watch, "queued");
  }
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
  return confirm;
}

test("单项取消等确认，阻断依赖并放行观察者", async t => {
  const { host } = await prepareHost(t);
  const confirm = await stopRunning(host, "one");
  confirm();
  await waitFor("watch");
  const view = await receipt(host, "batch", settled);
  blocked(view, "must", "stop");
  assert.equal(view.status, "failed");
  assert.deepEqual(statuses(view), { must: "failed", watch: "done", stop: "cancelled" });
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop", "watch"]);
});

test("取消未确认时两类后继仍须等待", async t => {
  const { host } = await prepareHost(t);
  const confirm = await stopRunning(host, "one");
  confirm("fail");
  const pending = await receipt(host, "batch", v => v.status === "unconfirmed");
  assert.deepEqual(failures, ["cancel:ticket-stop"]);
  assert.deepEqual(statuses(pending), { must: "queued", watch: "queued", stop: "unconfirmed" });
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
});

test("整批取消不启动观察者，重启后仍全部取消", async t => {
  const { host, restart } = await prepareHost(t);
  const confirm = await stopRunning(host, "all");
  confirm();
  const view = await receipt(host, "batch", settled);
  const cancelled = { must: "cancelled", watch: "cancelled", stop: "cancelled" };
  assert.equal(view.status, "cancelled");
  assert.deepEqual(statuses(view), cancelled);
  const restored = await restart();
  assert.deepEqual(statuses(await restored.query("batch")), cancelled);
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
});

test("停止尚在等前置的项，立即推进后继且不再补发", async t => {
  const { host } = await prepareHost(t);
  const release = hold("first");
  await host.submit("waiting", {
    tasks: tasks("first", "middle", "must", "watch"),
    schedule: { relations: {
      middle: { dependsOn: ["first"] },
      must: { dependsOn: ["first", "middle"] },
      watch: { observes: ["must"] },
    } },
  });
  await waitFor("first");
  await host.control("waiting", "stop", "middle");
  // first 尚未结束；确认取消 middle 就应阻断 must，观察者无需等 first。
  await waitFor("watch");
  release();
  const view = await receipt(host, "waiting", settled);
  blocked(view, "must", "middle");
  assert.deepEqual(statuses(view), { first: "done", middle: "cancelled", must: "failed", watch: "done" });
  assert.deepEqual(starts, ["first", "watch"], "停止待发项后，前置成功也不能重新派发它");
});

test("整批恢复保留单项暂停，观察者等待额度重试成功", async t => {
  const idle = idleGuard(60_000, () => assert.fail("验收期间意外闲退"));
  const { host } = await prepareHost(t, idle);
  idle.block("startup", false);
  const release = hold("prepare");
  await host.submit("pause", {
    tasks: tasks("watch", "work", "prepare"),
    schedule: { relations: { watch: { observes: ["work"] }, work: { dependsOn: ["prepare"] } } },
  });
  await waitFor("prepare");
  await host.control("pause", "pause", "work");
  await host.control("pause", "pause");
  release();
  const paused = await receipt(host, "pause", v => statuses(v).prepare === "done");
  assert.deepEqual(statuses(paused), { watch: "paused", work: "paused", prepare: "done" });
  const resumed = await host.control("pause", "resume");
  assert.equal(resumed.status, "paused");
  assert.deepEqual(statuses(resumed), { watch: "queued", work: "paused", prepare: "done" });
  assert.deepEqual(starts, ["prepare"]);
  assert(idle.inspect().blockers.length, "仅余暂停的待发项及其观察者时不能闲退");
  // 只暂停动态申请的池，观察者仍有 CPU 可用，不能靠资源竞争掩盖提前派发。
  await host.manage("pause-limit", { name: "gpu" });
  await host.control("pause", "resume", "work");
  await waitFor("waiting");
  assert.deepEqual(statuses(await host.query("pause")), { watch: "queued", work: "running", prepare: "done" });
  await host.manage("resume-limit", { name: "gpu" });
  await waitFor("watch");
  await receipt(host, "pause");
  assert.deepEqual(starts, ["prepare", "work", "watch"]);
  assert.deepEqual(idle.inspect().blockers, []);
});
