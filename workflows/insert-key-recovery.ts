// node workflows/insert-key-recovery.ts。另一批接回子调用不能代替父项结算，也不能让父项永远等下去。
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import { keys, runs } from "./support/insert-key/trace.ts";

async function fixture(dir: string) {
  const file = (name: string) => join(dir, name);
  process.env.JR_HOME = file("home");
  const parent = join(import.meta.dirname, "support/insert-key/parent.ts");
  const child = join(import.meta.dirname, "support/insert-key/child.ts");
  runs.length = 0;
  keys.clear();
  const config = file("host.json");
  await writeFile(config, JSON.stringify({
    state: "state.json", log: "host.log", init: { limits: { cpu: 1 }, plugins: {
      old: { module: parent + "#old", uses: { cpu: 1 } },
      child: { module: child, readOnly: true },
      parent: { module: parent, slots: ["/from"] },
    } },
  }));
  return config;
}

async function scenario(mode: "direct" | "cross" | "guard") {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-insert-key-"));
  const config = await fixture(dir.path);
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
      assert.equal(keys.get("P"), "lookup");
      assert.equal(keys.get("B"), "lookup");
    }
    if (mode !== "direct") {
      await host.submit("C", { run: child });
      assert.partialDeepStrictEqual(await receipt("C"), { status: "done", items: [{ result: "lookup" }] });
      await waiting();
      assert.deepEqual(runs, resumed);
    }

    // 即使 C 已拿到结果，B 的求键仍应停在 ctx.get；重开后由原单继续。
    if (!guard) assert.equal(keys.has("B"), false);
    await restart();
    if (guard) {
      await waiting();
      await host.manage("activate", intent);
      await host.control("A", "resume");
      await waiting();
      assert.equal((await receipt("P")).status, "unconfirmed");
    } else {
      assert.partialDeepStrictEqual(await receipt("B"), {
        status: "done", items: [{ result: "parent-result" }], activation: { pause: { status: "released" } },
      });
      assert.equal(keys.get("B"), "lookup");
      assert.partialDeepStrictEqual(await receipt("A"), { status: "done", items: [{ result: "old-result" }] });
    }
  } finally {
    await host.close();
  }
  assert.deepEqual(runs, guard ? resumed : [...resumed, "B", "A"]);
}

await test("中断求键：原位接回子调用，父项和旧批各执行一次", () => scenario("direct"));
await test("中断求键：另一批先接回子调用，父项和旧批各执行一次", () => scenario("cross"));
await test("同键父业务已受理未明，不重发、不回接", () => scenario("guard"));
