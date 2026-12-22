// node workflows/insert-key-recovery.ts。另一批接回子调用不能代替父项结算，也不能让父项永远等下去。
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { openHost } from "../src/host.ts";
import { object } from "../src/model.ts";

async function fixture(dir: string) {
  const file = (name: string) => join(dir, name);
  process.env.JR_HOME = file("home");
  await writeFile(file("probe.mjs"), "export const runs = [], keys = {};");
  const probe: { runs: string[]; keys: Record<string, string> } = await import(pathToFileURL(file("probe.mjs")).href);
  await writeFile(file("child.mjs"), `
    import { runs } from "./probe.mjs";
    export const key = id => id;
    export default async (id, ctx) => {
      runs.push("child:" + id);
      await ctx.save("ticket:" + id);
      throw new Error("子调用已受理，回包中断");
    };
    export function resume(ticket) { runs.push("resume:" + ticket); return "lookup"; }
  `);
  await writeFile(file("parent.mjs"), `
    import { runs, keys } from "./probe.mjs";
    export async function key({ id, from }, ctx) {
      const value = await ctx.get(from);
      // 即使重复求键也返回同一结果；不能用探针异常替宿主拦住父业务重发。
      keys[id] = value;
      return value;
    }
    export default async ({ id }, ctx) => {
      runs.push(id);
      if (id === "P") {
        await ctx.save("prior");
        throw new Error("同键父业务已受理，无 resume");
      }
      return "parent-result";
    };
    export function old() { runs.push("A"); return "old-result"; }
  `);
  const config = file("host.json");
  await writeFile(config, JSON.stringify({
    state: "state.json", log: "host.log", init: { limits: { cpu: 1 }, plugins: {
      old: { module: "./parent.mjs#old", uses: { cpu: 1 } },
      child: { module: "./child.mjs", readOnly: true },
      parent: { module: "./parent.mjs", slots: ["/from"] },
    } },
  }));
  return { ...probe, config, snapshot: file("state.json") };
}

async function scenario(mode: "direct" | "cross" | "guard") {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-insert-key-"));
  const { config, snapshot, runs, keys } = await fixture(dir.path);
  let host = await openHost(config);
  async function restart() {
    await host.close();
    host = await openHost(config);
  }
  async function receipt(id: string) {
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const view = await host.query(id);
      if (view.status !== "queued" && view.status !== "running") return view;
      await delay(5, undefined, { signal });
    }
  }

  const guard = mode === "guard";
  const started = guard ? ["P", "child:K"] : ["child:K"];
  const resumed = [...started, "resume:ticket:K"];
  try {
    if (guard) {
      await host.submit("P", { run: { $parent: { id: "P", from: "lookup" } } });
      assert.equal((await receipt("P")).status, "unconfirmed");
      await restart();
      assert.equal((await receipt("P")).status, "unconfirmed");
    }
    const child = { $child: "K" };
    await host.manage("pause-limit", { name: "cpu" });
    const a = await host.submit("A", { run: { $old: null } });
    const b = await host.submitHeld("B", { run: { $parent: { id: "B", from: child } } });
    const before = await host.manage("inspect", {});
    assert("queue" in before);
    const intent = {
      batchId: "B", submissionId: b.submissionId, revision: before.queue.revision,
      pause: { batchId: "A", submissionId: a.submissionId, items: ["default"] },
    };
    async function waiting() {
      assert.partialDeepStrictEqual(await receipt("B"), {
        submissionId: b.submissionId, status: "unconfirmed", activation: { pause: { status: "waiting" } },
      });
      const old = await host.query("A");
      assert.equal(old.submissionId, a.submissionId);
      assert.equal(old.status, "paused");
      assert.deepEqual(old.items[0].pausedBy, ["B"]);
      const state = await host.manage("inspect", {});
      assert("pausedLimits" in state);
      assert.deepEqual(state.pausedLimits, []);
    }
    await host.manage("activate", intent);
    await host.manage("resume-limit", { name: "cpu" });
    await waiting();
    assert.deepEqual(runs, started);
    if (guard) {
      // B 先续查并求出 P 的键，命中未决根；没有 B 根位置也不能重发。
      await restart();
      await waiting();
      assert.deepEqual(keys, { P: "lookup", B: "lookup" });
    }
    if (mode !== "direct") {
      await host.submit("C", { run: child });
      assert.partialDeepStrictEqual(await receipt("C"), { status: "done", items: [{ result: "lookup" }] });
      await waiting();
      assert.deepEqual(runs, resumed);
    }

    // 正常关闭后只读核对：同一子调用的所有位置，以及是否已有父业务。
    await host.close();
    if (!guard) assert.deepEqual(keys, {}, "B 求键应中断在 ctx.get");
    const saved: unknown = JSON.parse(await readFile(snapshot, "utf8"));
    assert(object(saved) && object(saved.data) && Array.isArray(saved.data.calls));
    const calls = saved.data.calls.map((call: unknown) => {
      assert(object(call) && object(call.state) && object(call.positions));
      return { action: call.action, status: call.state.status, at: Object.keys(call.positions).sort() };
    });
    const at = ['["B","default","/from"]'];
    if (mode !== "direct") at.push('["C","default"]');
    assert.deepEqual(calls.filter(c => c.action === "child"),
      [{ action: "child", status: mode === "direct" ? "running" : "done", at }]);
    assert.deepEqual(calls.filter(c => c.action === "parent"),
      guard ? [{ action: "parent", status: "unconfirmed", at: ['["P","default"]'] }] : []);

    host = await openHost(config);
    const recovered = await receipt("B");
    if (guard) {
      assert.equal(recovered.status, "unconfirmed", "同键父业务未确认，不能放行");
      await waiting();
      await host.manage("activate", intent);
      await host.control("A", "resume");
      await waiting();
      assert.equal((await receipt("P")).status, "unconfirmed");
    } else {
      assert.equal(recovered.status, "done", "求键子调用已接续，未发出的父项必须继续");
      assert.equal(keys.B, "lookup");
      assert.partialDeepStrictEqual(recovered, {
        status: "done", items: [{ result: "parent-result" }], activation: { pause: { status: "released" } },
      });
      assert.partialDeepStrictEqual(await receipt("A"), { status: "done", items: [{ result: "old-result" }] });
    }
    await restart();
    assert.equal((await receipt("B")).status, guard ? "unconfirmed" : "done");
    assert.equal((await receipt("A")).status, guard ? "paused" : "done");
  } finally {
    await host.close();
  }
  assert.deepEqual(runs, guard ? resumed : [...resumed, "B", "A"]);
}

await test("中断求键：原位接回子调用，父项和旧批各执行一次", () => scenario("direct"));
await test("中断求键：另一批先接回子调用，父项和旧批各执行一次", () => scenario("cross"));
await test("同键父业务已受理未明，不重发、不回接", () => scenario("guard"));
