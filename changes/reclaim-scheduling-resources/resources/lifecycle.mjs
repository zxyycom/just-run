// 从 JR 根运行。旧宿主只读两仓的 Git 对象；同一进程的候选宿主直接加载工作区源码。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, readFile, readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { openStore } from "../../../src/store.ts";
import { hostFixture, waitForReceipt } from "../../../tests/support/host.ts";

const jr = new URL("../../../", import.meta.url);
const core = new URL("vendor/scheduler-core/", jr);
const sources = [[jr, "c2a2400"], [core, "85257ff"]];
const source = url => sources.find(([root]) => url.startsWith(root.href + "src/"));
const loaded = new Set();
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (context.parentURL?.endsWith("?old") && source(result.url)) result.url += "?old";
    return result;
  },
  load(url, context, next) {
    if (!url.endsWith("?old")) return next(url, context);
    const [root, commit] = source(url);
    const path = url.slice(root.href.length, -4);
    loaded.add(commit + ":" + path);
    const text = execFileSync("git", ["show", commit + ":" + path], { cwd: root, encoding: "utf8" });
    return { format: "module-typescript", source: text, shortCircuit: true };
  },
});
const old = await import("../../../src/host.ts?old");
for (const key of ["c2a2400:src/host.ts", "c2a2400:src/scheduler.ts", "85257ff:src/state.ts", "85257ff:src/queue.ts"]) {
  assert(loaded.has(key), "未加载基线：" + key);
}

const request = (id, cpu = 1) => ({
  run: { $job: { id, cpu } }, schedule: { limits: { cpu } },
});
const local = state => Object.keys(state.limits).filter(name => name.startsWith("batch-")).length;
const read = async file => JSON.parse(await readFile(file, "utf8"));

for (const before of [true, false]) for (const mode of ["unique", "reuse", "shared"]) {
  test((before ? "旧版 " : "候选 ") + mode, async t => {
    const fixture = await hostFixture(t);
    const { file, put, open, close } = fixture;
    await put("job.mjs", `
      export default async ({ id, cpu }, ctx) => {
        await ctx.requestUsage({ cpu }, { id });
        return id;
      };
    `);
    const init = { limits: { cpu: 2 }, plugins: { job: "./job.mjs" } };
    const config = await put("host.json", { state: "state", log: "events", init });
    const rows = [];
    for (let i = 1; i <= 4; i++) {
      const host = before ? await old.openHost(config) : await open();
      const id = "b" + (mode === "reuse" ? 1 : i);
      const input = request("r" + i);
      if (mode === "shared") delete input.schedule;
      try {
        await host.submit(id, input);
        assert.partialDeepStrictEqual(await waitForReceipt(host, id), { status: "done", items: [{ result: "r" + i }] });
        await host.control(id, "cleanup");
      } finally {
        if (before) await host.close();
        else await close();
      }
      const { scheduler: { state, policies }, calls, batches } = (await read(file("state"))).data;
      for (const list of [policies, calls, batches, state.tasks, state.queue.requests]) assert.equal(list.length, 0);
      assert.equal(state.retired.length, i);
      assert.equal(state.queue.retired.length, i);
      assert.equal(state.limits["shared:cpu"], 2);
      rows.push(local(state));
      assert.equal(local(state), !before || mode === "shared" ? 0 : mode === "reuse" ? 1 : i);
    }
    console.log({ before, mode, rows, total: rows.reduce((sum, n) => sum + n, 0) });
    if (before && mode === "unique") await migrate(fixture, config, init);
  });
}

async function migrate({ file, put, open, close }, config, init) {
  // 旧版再接受一批待激活工作和一张外部票。分别保存关闭前的连续增量与关闭后的完整快照。
  async function capture(from, to) {
    assert.equal((await read(file(from))).format, 2);
    const segments = await readdir(file(from + ".journal"));
    assert.equal(segments.length, 1);
    const log = await readFile(file(from + ".journal/" + segments[0]), "utf8");
    await cp(file(from), file(to));
    await cp(file(from + ".journal"), file(to + ".journal"), { recursive: true });
    return log.trimEnd() ? log.trimEnd().split("\n").length : 0;
  }
  const lease = { id: "lease", owner: "tester" };
  const writer = await old.openHost(config);
  let held, records;
  try {
    held = await writer.submitHeld("peer", request("peer"));
    const result = await writer.manage("lease", { ...lease, op: "acquire", uses: { cpu: 1 } });
    assert.equal(result.status, "granted");
    records = await capture("state", "journal");
    assert(records > 0);
  } finally {
    await writer.close();
  }
  const baseline = (await read(file("state"))).data.scheduler.state;
  assert.equal(local(baseline), 5);
  for (const name of ["state", "journal"]) {
    await put("restore.json", { state: name, log: "events", init });
    let current = await open("restore.json");
    const first = await current.manage("inspect", {});
    assert.equal(first.queue.revision, baseline.revision + 1);
    assert.deepEqual(first.usage, { cpu: 1 });
    // 暂停共享池会保存宿主状态，但不改变待激活位置或在途票的内核修订。
    await current.manage("pause-limit", { name: "cpu" });
    // 在正常关停合并前，读取首个普通写入后的增量副本；不能用重开时再做一次迁移来冒充落盘。
    const persisted = name + "-saved";
    const count = await capture(name, persisted);
    assert.equal(count, name === "journal" ? records + 1 : 0);
    const store = await openStore(file(persisted));
    try {
      const { state, pausedLimits } = store.saved.data.scheduler;
      assert.deepEqual(pausedLimits, ["cpu"]);
      assert.equal(local(state), 1);
      assert.equal(state.revision, first.queue.revision);
    } finally {
      await store.close({ checkpoint: false });
    }
    await close();
    const saved = (await read(file(name))).data.scheduler.state;
    assert.equal(local(saved), 1);
    assert.deepEqual(saved.retired, baseline.retired);
    assert.deepEqual(saved.queue.retired, baseline.queue.retired);
    current = await open("restore.json");
    const again = await current.manage("inspect", {});
    assert.deepEqual(again.queue, first.queue);
    assert.deepEqual(again.usage, { cpu: 1 });
    console.log({ name, count, revisions: [baseline.revision, first.queue.revision, saved.revision, again.queue.revision] });
    await current.manage("resume-limit", { name: "cpu" });
    await current.manage("activate", { batchId: "peer", submissionId: held.submissionId });
    assert.equal((await waitForReceipt(current, "peer")).status, "done");
    assert.equal((await current.manage("lease", { ...lease, op: "release" })).status, "released");
    await current.submit("b1", request("new", 2));
    assert.partialDeepStrictEqual(await waitForReceipt(current, "b1"), { status: "done", items: [{ result: "new" }] });
    assert.deepEqual((await current.manage("inspect", {})).usage, { cpu: 0 });
    await close();
  }
}
