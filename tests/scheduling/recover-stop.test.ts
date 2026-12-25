import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { openHost, readHostConfig } from "../../plugins/just-run/service/host/host.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { openStore } from "../../plugins/just-run/service/state/store.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { inspect, inspectUntil, until } from "./support/host.ts";

type Scenario = {
  binding: "配置" | "接入";
  submission: "普通" | "插队";
  mode: "queued" | "running" | "shared" | "missing";
};
async function interrupted(t: TestContext, { binding, submission, mode }: Scenario) {
  const attached = binding === "接入";
  const insert = submission === "插队";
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
      const target = { project: "./jr.yaml" };
      const result = await source.manage("preview-attach", target);
      assert("preview" in result && object(result.preview) && typeof result.preview.revision === "string");
      await source.manage("attach", { ...target, revision: result.preview.revision });
    }
    await source.manage("pause-limit", { name: "cpu" });
    if (insert) {
      const old = await source.submit("A", request("old"));
      const held = await source.submitHeld("B", request(mode));
      submissionId = held.submissionId;
      const before = await inspect(source);
      await source.manage("activate", {
        batchId: "B", submissionId, revision: before.queue.revision,
        pause: { batchId: "A", submissionId: old.submissionId, items: ["old"] },
      });
    } else submissionId = (await source.submit("B", request(mode))).submissionId;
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
        if (attached && mode !== "missing") cpSync(config.state + ".grants", saved.state + ".grants", { recursive: true });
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

  const restored = await openHost(saved);
  try {
    const state = await inspect(restored);
    assert(state.plugins.some(p => p.name === "job" && p.available === (mode !== "missing")));
    const b = await restored.query("B");
    assert.equal(b.submissionId, submissionId);
    assert.equal(b.status, mode === "queued" ? "cancelled" : "unconfirmed");
    if (insert) {
      assert.partialDeepStrictEqual(b, { activation: { pause: { status: mode === "queued" ? "released" : "waiting" } } });
      if (mode !== "queued") assert.deepEqual((await restored.query("A")).items[0].pausedBy, ["B"]);
    }
    if (mode === "queued") assert(state.items.some(row => row.batchId === "B" && row.status === "stopped"));
    if (mode !== "running" && mode !== "missing") {
      await restored.manage("resume-limit", { name: "cpu" });
      if (mode === "shared") {
        const waiting = await inspect(restored);
        assert(waiting.items.some(row => row.batchId === "B" && row.status === "paused"),
          "停止中的 B 不能为唯一其他等待者已暂停的共享原票提供准入许可");
        assert.deepEqual(starts(), []);
        await restored.control("C", "resume", mode);
        await until(async () => (await restored.query("C")).status === "done" && (await restored.query("B")).status === "done");
      }
      if (insert) await until(async () => (await restored.query("A")).status === "done");
    }
  } finally {
    await restored.close();
  }

  if (mode === "missing") {
    assert.deepEqual(starts(), []);
    cpSync(config.state + ".grants", saved.state + ".grants", { recursive: true });
  }
  const reopened = await openHost(saved);
  try {
    const b = await reopened.query("B");
    assert.equal(b.submissionId, submissionId);
    assert.equal(b.status, mode === "shared" ? "done" : mode === "running" ? "unconfirmed" : "cancelled");
    if (insert) {
      if (mode === "missing") {
        await reopened.manage("resume-limit", { name: "cpu" });
        await until(async () => (await reopened.query("A")).status === "done");
      }
      assert.equal((await reopened.query("A")).status, mode === "running" ? "paused" : "done");
      assert.partialDeepStrictEqual(b, { activation: { pause: { status: mode === "running" ? "waiting" : "released" } } });
    }
  } finally {
    await reopened.close();
  }
  const expected: string[] = mode === "running" || mode === "shared" ? [mode] : [];
  if (insert && mode !== "running") expected.push("old");
  assert.deepEqual(starts(), expected);
}

// 配置绑定下分别改变停止对象和暂停归属；接入只增加归档完整与缺失的对照。
const cases: Scenario[] = [
  { binding: "配置", submission: "普通", mode: "queued" },
  { binding: "配置", submission: "插队", mode: "queued" },
  { binding: "配置", submission: "插队", mode: "running" },
  { binding: "配置", submission: "插队", mode: "shared" },
  { binding: "接入", submission: "插队", mode: "queued" },
  { binding: "接入", submission: "插队", mode: "missing" },
];
for (const sample of cases) {
  const { binding, submission, mode } = sample;
  test(`停止中断：${binding}绑定，${submission}提交，${mode}`, t => interrupted(t, sample));
}
