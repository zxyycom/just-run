import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { hostFixture, waitForReceipt } from "../support/host.ts";
import { inspect } from "./support/host.ts";
import { keys, runs } from "./support/insert-key/trace.ts";

async function fixture(t: TestContext) {
  const { put, open, close } = await hostFixture(t);
  const parent = join(import.meta.dirname, "support/insert-key/parent.ts");
  const child = join(import.meta.dirname, "support/insert-key/child.ts");
  runs.length = 0;
  keys.clear();
  await put("host.json", {
    state: "state.json", log: "host.log", init: { limits: { cpu: 1 }, plugins: {
      old: { module: parent + "#old", uses: { cpu: 1 } },
      child: { module: child, readOnly: true },
      parent: { module: parent, slots: ["/from"] },
    } },
  });
  return { open, close };
}

async function scenario(t: TestContext, mode: "direct" | "cross" | "guard") {
  const { open, close } = await fixture(t);
  let host = await open();
  const receipt = (id: string) => waitForReceipt(host, id);
  const guard = mode === "guard";
  const started = guard ? ["P", "child:K"] : ["child:K"];
  const resumed = [...started, "resume:ticket:K"];
  if (guard) {
    await host.submit("P", { run: { $parent: { id: "P", from: "lookup" } } });
    assert.equal((await receipt("P")).status, "unconfirmed");
    host = await open();
    assert.equal((await receipt("P")).status, "unconfirmed");
  }
  const child = { $child: "K" };
  await host.manage("pause-limit", { name: "cpu" });
  const a = await host.submit("A", { run: { $old: null } });
  const b = await host.submitHeld("B", { run: { $parent: { id: "B", from: child } } });
  const before = await inspect(host);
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
    const state = await inspect(host);
    assert.deepEqual(state.pausedLimits, []);
  }
  await host.manage("activate", intent);
  await host.manage("resume-limit", { name: "cpu" });
  await waiting();
  assert.deepEqual(runs, started);
  if (guard) {
    // B 先续查并求出 P 的键，命中未决根；没有 B 根位置也不能重发。
    host = await open();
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
  host = await open();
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
  await close();
  assert.deepEqual(runs, guard ? resumed : [...resumed, "B", "A"]);
}

test("中断求键：原位接回子调用，父项和旧批各执行一次", t => scenario(t, "direct"));
test("中断求键：另一批先接回子调用，父项和旧批各执行一次", t => scenario(t, "cross"));
test("同键父业务已受理未明，不重发、不回接", t => scenario(t, "guard"));
