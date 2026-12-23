// node workflows/recover-stop.ts。只复制 stop 已保存、取消尚未送达时的隔离现场。
import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { copyFile, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openHost, readHostConfig } from "../src/host.ts";
import { object } from "../src/model.ts";
import { openStore } from "../src/store.ts";

async function until(check: () => Promise<boolean>) {
  const signal = AbortSignal.timeout(5000);
  while (!await check()) await delay(5, undefined, { signal });
}

type Scenario = {
  binding: "配置" | "接入";
  submission: "普通" | "插队";
  mode: "queued" | "running" | "shared" | "missing";
};
async function interrupted({ binding, submission, mode }: Scenario) {
  const attached = binding === "接入";
  const insert = submission === "插队";
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-stop-"));
  const file = (name: string) => join(lab.path, name);
  process.env.JR_HOME = lab.path;
  const job = { module: "./job.mjs", uses: { cpu: 1 }, slots: ["/parts/*/from"] };
  await writeFile(file("config.json"), JSON.stringify({
    state: "state", log: "events", init: { limits: { cpu: 1 }, plugins: attached ? {} : { job } },
  }));
  if (attached) await writeFile(file("jr.yaml"), JSON.stringify({
    name: "probe", version: "1.0.0", defaultService: "worker", limits: { cpu: 1 },
    exports: { services: { worker: { actions: ["job"] } }, actions: { job } },
  }));
  await writeFile(file("calls"), "");
  const starts = () => readFileSync(file("calls"), "utf8").split("\n").filter(Boolean);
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
      const before = await source.manage("inspect", {});
      assert("queue" in before);
      await source.manage("activate", {
        batchId: "B", submissionId, revision: before.queue.revision,
        pause: { batchId: "A", submissionId: old.submissionId, items: ["old"] },
      });
    } else submissionId = (await source.submit("B", request(mode))).submissionId;
    await until(async () => {
      const state = await source.manage("inspect", {});
      return "plugins" in state && state.items.some(row => row.batchId === "B" && row.status === "paused");
    });
    if (mode === "running") {
      await source.manage("resume-limit", { name: "cpu" });
      await until(async () => starts().includes("running"));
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
    const unsubscribe = source.subscribe(({ kind }) => {
      if (kind !== "stop") return;
      cpSync(config.state, saved.state);
      cpSync(config.state + ".journal", saved.state + ".journal", { recursive: true });
      if (attached && mode !== "missing") cpSync(config.state + ".grants", saved.state + ".grants", { recursive: true });
      captured = true;
    });
    try {
      await source.control("B", "stop");
    } finally {
      unsubscribe();
    }
    assert(captured, "须在取消送达前取得 stop 快照和日志");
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
    const state = await restored.manage("inspect", {});
    assert("plugins" in state && state.plugins.some(p => p.name === "job" && p.available === (mode !== "missing")));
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
        const waiting = await restored.manage("inspect", {});
        assert("plugins" in waiting && waiting.items.some(row => row.batchId === "B" && row.status === "paused"),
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
  await test(`停止中断：${binding}绑定，${submission}提交，${mode}`, () => interrupted(sample));
}
