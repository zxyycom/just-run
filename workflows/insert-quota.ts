// node workflows/insert-quota.ts：只在临时进程内宿主验证插队准入与回接。
import assert from "node:assert/strict";
import { readdirSync, renameSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { openHost } from "../src/host.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-insert-quota-"));
const file = (name: string) => join(lab.path, name);
process.env.JR_HOME = file("home");
await writeFile(file("jobs.mjs"), `
  export async function root(input, ctx) {
    const [result] = await Promise.all([
      ctx.call(input.child),
      ctx.requestUsage({ gpu: 1 }, { id: "root-gpu" }),
    ]);
    return result;
  }
  export async function child(release, ctx) {
    if (release && !ctx.setUsage({}).ok) throw new Error("归还 CPU 失败");
    await ctx.requestUsage({ cpu: 1, gpu: 1 }, { id: "child-gpu" });
    return "finished";
  }
  export function urgent() { return "inserted"; }
`);

async function until(ready: () => boolean | Promise<boolean>) {
  const signal = AbortSignal.timeout(5000);
  while (!await ready()) await delay(5, undefined, { signal });
}

async function scenario(release: boolean) {
  const config = file("host-" + release + ".json");
  await writeFile(config, JSON.stringify({
    state: "state-" + release, log: "events",
    init: { limits: { cpu: 1, gpu: 2 }, plugins: {
      root: { module: "./jobs.mjs#root", slots: ["/child"] },
      child: { module: "./jobs.mjs#child", uses: { cpu: 1 } },
      urgent: { module: "./jobs.mjs#urgent", uses: { cpu: 1 } },
    } },
  }));
  const host = await openHost(config);
  async function inspect() {
    const view = await host.manage("inspect", {});
    assert("queue" in view);
    return view;
  }
  try {
    await host.manage("pause-limit", { name: "gpu" });
    const old = await host.submit("old", { run: { $root: { child: { $child: release } } } });
    const held = await host.submitHeld("urgent", { run: { $urgent: null } });
    await until(async () => {
      const { items } = await inspect();
      return ["root-gpu", "child-gpu"].every(id =>
        items.some(row => row.request?.requestId === id && row.request.status === "paused"));
    });
    const before = await inspect();
    assert.deepEqual(before.usage, { cpu: release ? 0 : 1, gpu: 0 });
    const pair = before.queue.entries.flatMap(row => row.ref ? [row.ref] : []);
    assert.deepEqual(pair.map(ref => [ref.batchId, ref.kind]).sort(), [["old", "usage"], ["urgent", "start"]]);
    const intent = {
      batchId: held.id, submissionId: held.submissionId, revision: before.queue.revision,
      pause: { batchId: old.id, submissionId: old.submissionId, items: ["default"] },
    };
    if (!release) {
      // 只移动两个可见的根位置。登记先后不固定，始终交换，避免空移动掩盖拒绝原因。
      const move = [{ target: pair[1], before: pair[0] }];
      const prior = await host.query(old.id);
      await assert.rejects(host.manage("activate", { ...intent, move }), { statusCode: 409 });
      assert.deepEqual(await host.query(held.id), held);
      assert.deepEqual(await host.query(old.id), prior);
      assert.deepEqual(await inspect(), before);
      // 只改序不会暂停增量申请，仍可使用原修订。
      await host.manage("reorder", { revision: before.queue.revision, move });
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
    assert.deepEqual((await inspect()).usage, { cpu: 0, gpu: 0 });
  } finally {
    await host.close();
  }
}

await test("根票未占额度但子调用持有 CPU：拒绝插队且不改变原单、意向和修订，普通改序仍可用", () => scenario(false));
await test("子调用已归还 CPU：允许插队，结算后自动回接嵌套申请", () => scenario(true));

// 排队申请已撤销，旧项改用同步 setUsage。只拦调度队列不足以保护回接的保存窗口。
async function releaseCheckpoint(fail: boolean) {
  const state = "release-" + fail;
  const probe = state + "-probe.mjs";
  await writeFile(file(probe), "export const events = [], finish = Promise.withResolvers();");
  const { events, finish }: { events: string[]; finish: PromiseWithResolvers<void> } =
    await import(pathToFileURL(file(probe)).href);
  await writeFile(file(state + ".mjs"), `
    import { events, finish } from "./${probe}";
    export async function urgent() {
      events.push("urgent");
      await finish.promise;
      return "B";
    }
    export async function old(_, ctx) {
      try { await ctx.requestUsage({ gpu: 1 }, { id: "gpu" }); }
      catch (error) { if (error.code !== "cancelled") throw error; }
      while (!ctx.setUsage({ cpu: 1 }).ok) {
        events.push("denied");
        await ctx.wait();
      }
      events.push("granted");
      return "A";
    }
  `);
  const config = file(state + ".json");
  await writeFile(config, JSON.stringify({
    state, log: "events", init: { limits: { cpu: 1, gpu: 1 }, plugins: {
      old: "./" + state + ".mjs#old", urgent: "./" + state + ".mjs#urgent",
    } },
  }));
  const host = await openHost(config);
  try {
    await host.manage("pause-limit", { name: "gpu" });
    const a = await host.submit("A", { run: { $old: null } });
    const b = await host.submitHeld("B", { run: { $urgent: null } });
    await until(async () => {
      const view = await host.manage("inspect", {});
      return "queue" in view && view.items.some(row => row.request?.requestId === "gpu" && row.request.status === "paused");
    });
    const view = await host.manage("inspect", {});
    assert("queue" in view);
    assert.deepEqual(view.usage, { cpu: 0, gpu: 0 });
    await host.manage("activate", {
      batchId: b.id, submissionId: b.submissionId, revision: view.queue.revision,
      pause: { batchId: a.id, submissionId: a.submissionId, items: ["default"] },
    });
    await until(() => events.includes("urgent"));
    assert.deepEqual(await host.manage("cancel-usage", { id: "gpu" }), { id: "gpu", status: "cancelled" });
    await until(() => events.includes("denied"));
    host.subscribe(({ kind }) => {
      if (kind === "release") events.push("release");
      if (!fail || kind !== "settle" || events.includes("removed")) return;
      // B 已确认结算。仅移走本用例的日志段，让紧随其后的回接写入失败。
      const dir = file(state + ".journal");
      const [entry] = readdirSync(dir);
      renameSync(join(dir, entry), file(state + "-removed"));
      events.push("removed");
    });
    finish.resolve();
    if (fail) {
      await until(() => events.includes("removed"));
      await assert.rejects(host.query("A"), { statusCode: 503, message: /托管快照写入失败/ });
    } else {
      await until(async () => (await host.query("A")).status === "done");
    }
  } finally {
    finish.resolve();
    if (events.includes("removed")) await assert.rejects(host.close(), /状态保存失败/);
    else await host.close();
  }
  assert.deepEqual(events.filter(e => e === "release" || e === "granted"), fail ? [] : ["release", "granted"],
    "只有回接保存成功才能发布回接并向旧项分配 CPU");
}

await test("回接保存成功后，旧项立即调额获准一次", () => releaseCheckpoint(false));
await test("回接保存失败时，旧项不能绕过等待取得新增额度", () => releaseCheckpoint(true));
