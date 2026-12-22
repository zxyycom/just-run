// node workflows/recover-stop.ts。复制停止意向刚落盘时的临时状态，不修改回执或调用事实。
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { openHost, readHostConfig } from "../src/host.ts";

async function until(check: () => Promise<boolean>) {
  const signal = AbortSignal.timeout(5000);
  while (!await check()) await delay(5, undefined, { signal });
}

async function interrupted(mode: "queued" | "running" | "shared") {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-stop-"));
  const file = (name: string) => join(lab.path, name);
  process.env.JR_HOME = file("home");
  await writeFile(file("config.json"), JSON.stringify({
    state: "state", log: "events", init: { limits: { cpu: 1 }, plugins: {
      job: { module: "./job.mjs", uses: { cpu: 1 }, slots: ["/parts/*/from"] },
    } },
  }));
  await writeFile(file("calls.mjs"), "export const starts = [];");
  await writeFile(file("job.mjs"), `
    import { once } from "node:events";
    import { starts } from "./calls.mjs";
    export const key = input => input.id;
    export default async ({ id }, ctx) => {
      if (id === "running") await ctx.save("remote");
      starts.push(id);
      if (id === "running" && !ctx.signal.aborted) await once(ctx.signal, "abort");
      ctx.signal.throwIfAborted();
      return id;
    };
  `);
  const { starts }: { starts: string[] } = await import(pathToFileURL(file("calls.mjs")).href);
  const config = await readHostConfig(file("config.json"));
  const saved = { ...config, state: file("captured") };
  const source = await openHost(config);
  try {
    await source.manage("pause-limit", { name: "cpu" });
    const request = (id: string) => ({ tasks: [{ id, run: { $job: { id, parts: [{ from: "local" }] } } }] });
    const old = await source.submit("A", request("old"));
    const held = await source.submitHeld("B", request(mode));
    await source.manage("activate", {
      batchId: "B", submissionId: held.submissionId, revision: 0, order: [{ batchId: "A", id: "old" }],
      pause: { batchId: "A", submissionId: old.submissionId, items: ["old"] },
    });
    await until(async () => {
      const state = await source.manage("inspect", {});
      return "orderRevision" in state && state.items.some(row => row.batchId === "B" && row.status === "paused");
    });
    if (mode === "running") {
      await source.manage("resume-limit", { name: "cpu" });
      await until(async () => starts.includes("running"));
    }
    if (mode === "shared") {
      let linked = false;
      const off = source.subscribe(({ kind }) => { if (kind === "call") linked = true; });
      try {
        await source.submit("C", request(mode));
        await until(async () => linked && (await source.query("C")).status === "queued");
      } finally { off(); }
    }
    let captured = false;
    source.subscribe(({ kind }) => {
      if (kind !== "stop") return;
      cpSync(config.state, saved.state);
      cpSync(config.state + ".journal", saved.state + ".journal", { recursive: true });
      captured = true;
    });
    await source.control("B", "stop");
    assert(captured, "须在取消送达前取得 stop 快照和日志");
  } finally {
    await source.close();
  }

  const restored = await openHost(saved);
  try {
    const b = await restored.query("B");
    if (mode !== "queued") {
      assert.equal(b.status, "unconfirmed");
      assert.equal((await restored.query("A")).status, "paused");
      if (mode === "running") {
        assert.deepEqual(starts, ["running"]);
        return;
      }
    } else {
      assert.equal(b.status, "cancelled");
      assert.partialDeepStrictEqual(b, { activation: { pause: { status: "released" } } });
      const state = await restored.manage("inspect", {});
      assert("orderRevision" in state && state.items.some(row => row.batchId === "B" && row.status === "stopped"));
    }
    await restored.manage("resume-limit", { name: "cpu" });
    await until(async () => (await restored.query("A")).status === "done");
    assert.deepEqual(starts, mode === "queued" ? ["old"] : ["shared", "old"]);
    assert.equal((await restored.query("B")).status, mode === "queued" ? "cancelled" : "done");
  } finally {
    await restored.close();
  }
  const reopened = await openHost(saved);
  try {
    assert.equal((await reopened.query("A")).status, "done");
    assert.deepEqual(starts, mode === "queued" ? ["old"] : ["shared", "old"]);
  } finally {
    await reopened.close();
  }
}

await test("中断停止：未获配的独占票撤销，不进入插件，老批仅回接一次", () => interrupted("queued"));
await test("中断停止：已进入插件的原单继续核对", () => interrupted("running"));
await test("中断停止：另一批仍在等待，保留共享票并按原调用结算", () => interrupted("shared"));
