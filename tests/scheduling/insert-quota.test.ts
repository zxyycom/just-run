import assert from "node:assert/strict";
import { readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openHost } from "../../plugins/just-run/service/host/host.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { inspect, inspectUntil, until } from "./support/host.ts";
import { events, finish, reset } from "./support/insert-quota/trace.ts";

const jobs = join(import.meta.dirname, "support/insert-quota/jobs.ts");

async function scenario(t: TestContext, release: boolean) {
  const { put } = await projectWorkspace(t);
  const config = await put("host.json", {
    state: "state", log: "events",
    init: { limits: { cpu: 1, gpu: 2 }, plugins: {
      root: { module: jobs + "#root", slots: ["/child"] },
      child: { module: jobs + "#child", uses: { cpu: 1 } },
      urgent: { module: jobs + "#urgent", uses: { cpu: 1 } },
    } },
  });
  const host = await openHost(config);
  try {
    await host.manage("pause-limit", { name: "gpu" });
    const old = await host.submit("old", { run: { $root: { child: { $child: release } } } });
    const held = await host.submitHeld("urgent", { run: { $urgent: null } });
    const before = await inspectUntil(host, ({ items }) => ["root-gpu", "child-gpu"].every(id =>
      items.some(row => row.request?.requestId === id && row.request.status === "paused")));
    assert.deepEqual(before.usage, { cpu: release ? 0 : 1, gpu: 0 });
    const pair = before.queue.entries.flatMap(row => row.ref ? [row.ref] : []);
    assert.deepEqual(pair.map(ref => [ref.batchId, ref.kind]).sort(), [["old", "usage"], ["urgent", "start"]]);
    // 只交换两个可见的根位置。两组使用相同的激活操作，唯一差异是子调用是否归还 CPU。
    const move = [{ target: pair[1], before: pair[0] }];
    const intent = {
      batchId: held.id, submissionId: held.submissionId, revision: before.queue.revision,
      move,
      pause: { batchId: old.id, submissionId: old.submissionId, items: ["default"] },
    };
    if (!release) {
      const prior = await host.query(old.id);
      await assert.rejects(host.manage("activate", intent), { statusCode: 409 });
      assert.deepEqual(await host.query(held.id), held);
      assert.deepEqual(await host.query(old.id), prior);
      assert.deepEqual(await inspect(host), before);
      // 只改序不会暂停增量申请，仍可使用原修订。
      const moved = await host.manage("reorder", { revision: before.queue.revision, move });
      assert("queue" in moved);
      assert.deepEqual(moved.queue.entries.flatMap(row => row.ref ? [row.ref] : []), [pair[1], pair[0]]);
    } else {
      assert.partialDeepStrictEqual(await host.manage("activate", intent), {
        activation: { status: "active", pause: { status: "waiting" } },
      });
      await until(async () => (await host.query(held.id)).status === "done");
      assert.partialDeepStrictEqual(await host.query(held.id), {
        activation: { pause: { status: "released" } }, items: [{ result: "inserted" }],
      });
    }
    await host.manage("resume-limit", { name: "gpu" });
    await until(async () => (await host.query(old.id)).status === "done");
    assert.partialDeepStrictEqual(await host.query(old.id), { items: [{ result: "finished" }] });
    assert.deepEqual((await inspect(host)).usage, { cpu: 0, gpu: 0 });
  } finally {
    await host.close();
  }
}

test("根票未占额度但子调用持有 CPU：拒绝插队且不改变原单、意向和修订，普通改序仍可用", t => scenario(t, false));
test("子调用已归还 CPU：允许插队，结算后自动回接嵌套申请", t => scenario(t, true));

// 排队申请已撤销，旧项改用同步 setUsage。只拦调度队列不足以保护回接的保存窗口。
async function releaseCheckpoint(t: TestContext, fail: boolean) {
  const { file, put } = await projectWorkspace(t);
  const state = "release";
  reset();
  const config = await put("host.json", {
    state, log: "events", init: { limits: { cpu: 1, gpu: 1 }, plugins: {
      old: jobs + "#old", urgent: jobs + "#interrupted",
    } },
  });
  const host = await openHost(config);
  let unsubscribe: (() => void) | undefined;
  try {
    await host.manage("pause-limit", { name: "gpu" });
    const a = await host.submit("A", { run: { $old: null } });
    const b = await host.submitHeld("B", { run: { $urgent: null } });
    const view = await inspectUntil(host, ({ items }) =>
      items.some(row => row.request?.requestId === "gpu" && row.request.status === "paused"));
    assert.deepEqual(view.usage, { cpu: 0, gpu: 0 });
    await host.manage("activate", {
      batchId: b.id, submissionId: b.submissionId, revision: view.queue.revision,
      pause: { batchId: a.id, submissionId: a.submissionId, items: ["default"] },
    });
    await until(() => events.includes("urgent"));
    assert.deepEqual(await host.manage("cancel-usage", { id: "gpu" }), { id: "gpu", status: "cancelled" });
    await until(() => events.includes("denied"));
    let removalError: Error | undefined;
    unsubscribe = host.subscribe(({ kind }) => {
      if (kind === "release") events.push("release");
      if (!fail || kind !== "settle" || removalError || events.includes("removed")) return;
      // B 已确认结算。仅移走本用例的日志段，让紧随其后的回接写入失败。
      try {
        const dir = file(state + ".journal");
        const entries = readdirSync(dir);
        assert.equal(entries.length, 1, "仅应有一段当前日志");
        renameSync(join(dir, entries[0]), file(state + "-removed"));
        events.push("removed");
      } catch (cause) { removalError = new Error("未能移走回接日志", { cause }); }
    });
    finish.resolve();
    if (fail) {
      await until(() => {
        if (removalError) throw removalError;
        return events.includes("removed");
      });
      await assert.rejects(host.query("A"), { statusCode: 503 });
    } else {
      await until(async () => (await host.query("A")).status === "done");
    }
  } finally {
    unsubscribe?.();
    finish.resolve();
    if (events.includes("removed")) await assert.rejects(host.close(), /保存/);
    else await host.close();
  }
  assert.deepEqual(events.filter(e => e === "release" || e === "granted"), fail ? [] : ["release", "granted"],
    "只有回接保存成功才能发布回接并向旧项分配 CPU");
}

test("回接保存成功后，旧项立即调额获准一次", t => releaseCheckpoint(t, false));
test("回接保存失败时，旧项不能绕过等待取得新增额度", t => releaseCheckpoint(t, true));
