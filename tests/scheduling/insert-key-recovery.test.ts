import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { hostFixture, waitForReceipt } from "../support/host.ts";
import { inspect } from "./support/host.ts";
import { keys, runs } from "./support/insert-key/trace.ts";

async function scenario(t: TestContext, mode: "cross" | "guard") {
  const { put, open, close } = await hostFixture(t);
  const parent = join(import.meta.dirname, "support/insert-key/parent.ts");
  const childModule = join(import.meta.dirname, "support/insert-key/child.ts");
  runs.length = 0;
  keys.clear();
  await put("host.json", {
    state: "state.json", log: "host.log", init: { limits: { cpu: 1 }, plugins: {
      old: { module: parent + "#old", uses: { cpu: 1 } },
      child: { module: childModule, readOnly: true },
      parent: { module: parent, slots: ["/from"] },
    } },
  });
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
    assert.partialDeepStrictEqual(await host.query("A"), {
      submissionId: a.submissionId, status: "paused", items: [{ pausedBy: ["B"] }],
    });
  }
  await host.manage("activate", intent);
  await host.manage("resume-limit", { name: "cpu" });
  await waiting();
  assert.deepEqual(runs, started);
  if (guard) {
    // B 在原位置接回子调用，求键命中未确认的 P；没有 B 根票也不能重发。
    host = await open();
    await waiting();
    assert.equal(keys.get("P"), "lookup");
    assert.equal(keys.get("B"), "lookup");
    assert.equal((await receipt("P")).status, "unconfirmed");
  } else {
    await host.submit("C", { run: child });
    assert.partialDeepStrictEqual(await receipt("C"), { status: "done", items: [{ result: "lookup" }] });
    await waiting();
    assert.deepEqual(runs, resumed);
    assert.equal(keys.has("B"), false, "C 已拿到结果，B 的求键仍应停在 ctx.get");
    host = await open();
    assert.partialDeepStrictEqual(await receipt("B"), {
      status: "done", items: [{ result: "parent-result" }], activation: { pause: { status: "released" } },
    });
    assert.equal(keys.get("B"), "lookup");
    assert.partialDeepStrictEqual(await receipt("A"), { status: "done", items: [{ result: "old-result" }] });
  }
  await close();
  assert.deepEqual(runs, guard ? resumed : [...resumed, "B", "A"]);
}

test("中断求键：另一批先接回子调用，父项和旧批各执行一次", t => scenario(t, "cross"));
test("原位接回子调用：同键父业务已受理未明，不重发、不回接", t => scenario(t, "guard"));
