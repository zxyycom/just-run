// node workflows/insert-quota.ts：只在临时进程内宿主验证插队准入与回接。
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
    assert("orderRevision" in view);
    return view;
  }
  async function until(ready: () => Promise<boolean>) {
    const signal = AbortSignal.timeout(5000);
    while (!await ready()) await delay(5, undefined, { signal });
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
    const order = [held, old].map(batch => ({ batchId: batch.id, id: "default" }));
    const intent = {
      batchId: held.id, submissionId: held.submissionId, revision: before.orderRevision, order,
      pause: { batchId: old.id, submissionId: old.submissionId, items: ["default"] },
    };
    if (!release) {
      const prior = await host.query(old.id);
      await assert.rejects(host.manage("activate", intent), { statusCode: 409 });
      assert.deepEqual(await host.query(held.id), held);
      assert.deepEqual(await host.query(old.id), prior);
      assert.deepEqual(await inspect(), before);
      // 只改序不会暂停增量申请，仍可使用原修订。
      await host.manage("reorder", { revision: before.orderRevision, order: order.slice(1) });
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
