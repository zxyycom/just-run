import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { openHost, readHostConfig } from "../../plugins/service/host/host.ts";
import { object } from "../../plugins/contracts/model.ts";
import { openStore } from "../../plugins/service/state/store.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { inspect, inspectUntil, until } from "./support/host.ts";

type Mode = "queued" | "running" | "shared" | "missing";

async function interrupted(t: TestContext, mode: Mode) {
  const attached = mode === "missing";
  const { file, put } = await projectWorkspace(t);
  const job = { module: "./job.mjs", uses: { cpu: 1 }, slots: ["/parts/*/from"] };
  await put("config.json", {
    state: "state", log: "events", init: { limits: { cpu: 1 }, plugins: attached ? {} : { job } },
  });
  if (attached) await put("jr.yaml", {
    name: "probe", version: "1.0.0", defaultService: "worker", limits: { cpu: 1 },
    exports: { services: { worker: { actions: ["job"] } }, actions: { job } },
  });
  const calls = await put("home/calls", "");
  const starts = () => readFileSync(calls, "utf8").split("\n").filter(Boolean);
  await copyFile(new URL("./support/recover-stop.mjs", import.meta.url), file("job.mjs"));
  const config = await readHostConfig(file("config.json"));
  const saved = { ...config, state: file("captured") };
  const source = await openHost(config);
  const request = (id: string) => ({ tasks: [{ id, run: { $job: { id, parts: [{ from: "local" }] } } }] });
  let submissionId;
  try {
    if (attached) {
      const target = { manifest: "./jr.yaml" };
      const result = await source.manage("preview-attach", target);
      assert("preview" in result && object(result.preview) && typeof result.preview.revision === "string");
      await source.manage("attach", { ...target, revision: result.preview.revision });
    }
    await source.manage("pause-limit", { name: "cpu" });
    const old = await source.submit("A", request("old"));
    const held = await source.submitHeld("B", request(mode));
    submissionId = held.submissionId;
    const before = await inspect(source);
    await source.manage("activate", {
      batchId: "B", submissionId, revision: before.queue.revision,
      pause: { batchId: "A", submissionId: old.submissionId, items: ["old"] },
    });
    await inspectUntil(source, state => state.items.some(row => row.batchId === "B" && row.status === "paused"));
    if (mode === "running") {
      await source.manage("resume-limit", { name: "cpu" });
      await until(() => starts().includes("running"));
    }
    if (mode === "shared") {
      let linked = false;
      const off = source.subscribe(({ kind }) => { if (kind === "call") linked = true; });
      try {
        await source.submit("C", request(mode));
        await until(async () => linked && (await source.query("C")).status === "queued");
      } finally { off(); }
      await source.control("C", "pause", mode);
    }
    let captured = false;
    let captureError: unknown;
    const unsubscribe = source.subscribe(({ kind }) => {
      if (kind !== "stop") return;
      // 宿主隔离观察者异常。复制必须同步完成，失败原因交还测试方。
      try {
        cpSync(config.state, saved.state);
        cpSync(config.state + ".journal", saved.state + ".journal", { recursive: true });
        captured = true;
      } catch (error) { captureError = error; }
    });
    try {
      await source.control("B", "stop");
    } finally {
      unsubscribe();
    }
    if (!captured) throw new Error("未在取消送达前取得 stop 快照和日志", { cause: captureError });
  } finally {
    await source.close();
  }

  // 先检查复制到的中断点，避免把原宿主已经完成的取消误当成恢复补撤。
  const store = await openStore(saved.state);
  try {
    const snapshot = store.saved;
    assert(object(snapshot) && object(snapshot.data) && Array.isArray(snapshot.data.calls));
    assert.partialDeepStrictEqual(snapshot.data.batches, [{ id: "B", submissionId, items: [{ stopping: true }] }]);
    const call: unknown = snapshot.data.calls.find((row: unknown) =>
      object(row) && object(row.origin) && object(row.origin.input) && row.origin.input.id === mode);
    assert(object(call) && object(call.positions));
    assert.equal(Object.keys(call.positions).length, mode === "shared" ? 2 : 1);
    assert.partialDeepStrictEqual(call, mode === "running"
      ? { state: { status: "running" }, progress: "remote" }
      : { state: { status: "queued" } });
  } finally {
    await store.close({ checkpoint: false });
  }

  if (attached) {
    // 只有这一组缺少动态接入归档；先验证不能补撤，再原样补回。
    const missing = await openHost(saved);
    try {
      assert((await inspect(missing)).plugins.some(p => p.name === "job" && !p.available));
      assert.partialDeepStrictEqual(await missing.query("B"), {
        submissionId, status: "unconfirmed", activation: { pause: { status: "waiting" } },
      });
      assert.deepEqual((await missing.query("A")).items[0].pausedBy, ["B"]);
    } finally {
      await missing.close();
    }
    assert.deepEqual(starts(), []);
    cpSync(config.state + ".grants", saved.state + ".grants", { recursive: true });
  }

  const restored = await openHost(saved);
  try {
    const state = await inspect(restored);
    assert(state.plugins.some(p => p.name === "job" && p.available));
    const exclusive = mode === "queued" || mode === "missing";
    assert.partialDeepStrictEqual(await restored.query("B"), {
      submissionId, status: exclusive ? "cancelled" : "unconfirmed",
      activation: { pause: { status: exclusive ? "released" : "waiting" } },
    });
    if (exclusive) assert(state.items.some(row => row.batchId === "B" && row.status === "stopped"));
    else assert.deepEqual((await restored.query("A")).items[0].pausedBy, ["B"]);
    if (mode !== "running") {
      await restored.manage("resume-limit", { name: "cpu" });
      if (mode === "shared") {
        const waiting = await inspect(restored);
        assert(waiting.items.some(row => row.batchId === "B" && row.status === "paused"),
          "停止中的 B 不能为唯一其他等待者已暂停的共享原票提供准入许可");
        assert.deepEqual(starts(), []);
        await restored.control("C", "resume", mode);
        await until(async () => (await restored.query("C")).status === "done" && (await restored.query("B")).status === "done");
      }
      await until(async () => (await restored.query("A")).status === "done");
    }
  } finally {
    await restored.close();
  }
  const expected = mode === "running" ? ["running"] : mode === "shared" ? ["shared", "old"] : ["old"];
  assert.deepEqual(starts(), expected);
}

for (const mode of ["queued", "running", "shared", "missing"] as const) {
  test("插队停止中断：" + mode, t => interrupted(t, mode));
}
