// node workflows/persistence.ts。合成上游只把外发与续查次数记在临时目录中。
import assert from "node:assert/strict";
import { once } from "node:events";
import { cp, mkdtempDisposable, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost, readHostConfig } from "../src/host.ts";
import type { Call } from "../src/runtime.ts";
import { openStore, prepareSnapshot } from "../src/store.ts";
import type { Snapshot } from "../vendor/scheduler-core/src/state.ts";

type Host = Awaited<ReturnType<typeof openHost>>;
async function done(host: Host, id: string) {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (view.status === "done") return view;
    if (Date.now() >= end) assert.fail(JSON.stringify(view));
    await delay(5);
  }
}

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-persist-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const history = () => readFile(file("sent"), "utf8");
async function segment(state: string) {
  const names = await readdir(state + ".journal");
  assert.equal(names.length, 1);
  return join(state + ".journal", names[0]);
}
await writeFile(file("job.mjs"), `
  import { appendFileSync } from "node:fs";
  import { once } from "node:events";
  const sent = value => appendFileSync(new URL("sent", import.meta.url), value + ";");
  export default async (value, ctx) => {
    sent("发" + value);
    if (value !== "b") return "已完成";
    await ctx.save({ order: 17, page: 1 });
    await ctx.save({ order: 17, page: 2 });
    process.emit("jr-persistence-saved");
    await once(ctx.signal, "abort");
    ctx.signal.throwIfAborted();
  };
  export function resume({order, page}) { sent("查" + order + "/" + page); return order; }
`);
await writeFile(file("host.json"), JSON.stringify({
  state: "state", log: "events",
  init: { limits: { cpu: 1 }, plugins: { job: { module: "./job.mjs", uses: { cpu: 1 } } } },
}));
const config = await readHostConfig(file("host.json"));
const crash = file("crash");
const request = { run: { $job: "b" } };
let host = await openHost(config);
try {
  await assert.rejects(host.submit("A", { run: { $job: "a" }, schedule: { priority: 0 } }),
    { statusCode: 400, message: /\/schedule\/priority/ });
  assert.equal((await host.list(0, 10)).total, 0);
  await host.submit("A", { run: { $job: "a" } });
  await done(host, "A");
} finally {
  await host.close();
}
const earlier = await readFile(config.state);
host = await openHost(config);
try {
  const saved = once(process, "jr-persistence-saved", { signal: AbortSignal.timeout(5000) });
  await host.submit("B", request);
  await saved;
  // 插件停在等待关机处，复制未关闭的磁盘现场；不复制通知日志。
  await cp(config.state, crash);
  await cp(config.state + ".journal", crash + ".journal", { recursive: true });
  const records = await readFile(await segment(crash), "utf8");
  assert(records.trimEnd().split("\n").length > 1, "需要跨连续增量恢复");
} finally {
  await host.close();
}
const full = await json(config.state);
assert.equal(full.format, 1);
assert.equal(full.data.scheduler.admissionVersion, 2);
const original: Snapshot = full.data.scheduler.state;
assert(original.tasks.some(row => row.status === "running" && row.run), "对照组必须保留在途票");
assert.equal(await history(), "发a;发b;");

async function rejectedStart(source: typeof config, expected: RegExp) {
  async function files() {
    const dir = source.state + ".journal";
    const contents = new Map([[source.state, await readFile(source.state)]]);
    for (const name of await readdir(dir)) contents.set(name, await readFile(join(dir, name)));
    return contents;
  }
  const before = await files();
  let opened: Host | undefined;
  try {
    await assert.rejects(async () => { opened = await openHost(source); }, expected);
  } finally {
    await opened?.close();
  }
  assert.deepEqual(await files(), before, "启动失败不能合并、清理或覆盖任何状态文件");
  assert.equal(await history(), "发a;发b;");
}

// 只把主文件退到 A 完成、B 尚未登记的时间点。不能把 B 当作从未提交。
const current = await readFile(crash);
await writeFile(crash, earlier);
await rejectedStart({ ...config, state: crash }, /读取失败/);
await writeFile(crash, current);
const invalid = file("invalid");
const fixture = await openStore(invalid);
try {
  await fixture.saveSnapshot(prepareSnapshot(full.data));
  // 换代时已建新段但尚未发布主文件。连这种可清理的空段也要等启动成功后再处理。
  const staged = await segment(invalid);
  await cp(staged, join(crash + ".journal", basename(staged)));
  await fixture.saveSnapshot(prepareSnapshot({ ...full.data, faults: undefined }));
} finally {
  await fixture.close({ checkpoint: false });
}
await rejectedStart({ ...config, state: crash, config: { ...config.config, init: false } }, /init 需要对象/);
await rejectedStart({ ...config, state: invalid }, /故障快照/);
const legacy = file("legacy");
const old = await openStore(legacy);
try {
  const scheduler = { ...full.data.scheduler, admissionVersion: 1 };
  await old.saveSnapshot(prepareSnapshot({ ...full.data, scheduler }));
} finally {
  await old.close();
}
await rejectedStart({ ...config, state: legacy }, /调度快照准入版本不支持/);
console.log("回退主文件、非法 init、缺失 faults 和旧调度版本均拒绝启动，磁盘现场未改");

// 同一份原单由崩溃现场接续，不再运行已完成项，不分配新票。重复提交只返回原回执。
host = await openHost({ ...config, state: crash, log: file("other-events") });
try {
  assert.partialDeepStrictEqual(await done(host, "A"), { items: [{ result: "已完成" }] });
  const receipt = await done(host, "B");
  assert.partialDeepStrictEqual(receipt, { items: [{ result: 17 }] });
  assert.deepEqual(await host.submit("B", request), receipt);
} finally {
  await host.close();
}
const restored = (await json(crash)).data;
// 发票计数相同不能证明票据相同。按调用号核对每张票，不约束序列化行序。
function tickets({ calls, scheduler }: { calls: Call[]; scheduler: { state: Snapshot } }) {
  const runs = new Map(scheduler.state.tasks.map(({ task, run }) => [task.id, run]));
  assert.equal(calls.length, 2);
  assert.equal(runs.size, calls.length);
  for (const { callId } of calls) assert(runs.get(callId));
  return runs;
}
assert.equal(restored.scheduler.state.lastRun, original.lastRun);
assert.deepEqual(tickets(restored), tickets(full.data));
assert.equal(await history(), "发a;发b;查17/2;");
console.log("完整快照对照：原票、原调用、完成结果与最后一次续查身份一致");

// 单写锁不阻止外部文件改动。缺件和同代重复都必须在确认、通知、派发前发现。
for (const mode of ["missing", "duplicate"]) {
  const state = file(mode);
  host = await openHost({ ...config, state });
  const events: string[] = [];
  host.subscribe(event => { events.push(event.kind); });
  const head = await segment(state);
  if (mode === "missing") await rename(head, file("held"));
  else await cp(head, head + ".duplicate");
  try {
    await assert.rejects(host.submit("X", request), { statusCode: 503 });
    await assert.rejects(host.submit("Y", request), { statusCode: 503 });
    assert.deepEqual(events, []);
  } finally {
    await assert.rejects(host.close(), /保存失败/);
  }
  if (mode === "missing") await rename(file("held"), head);
  else await rename(head + ".duplicate", file("extra"));
  host = await openHost({ ...config, state });
  try {
    assert.equal((await host.list(0, 10)).total, 0);
    assert.equal(await history(), "发a;发b;查17/2;");
  } finally {
    await host.close();
  }
}
console.log("增量提交失败不回执、不通知、不派发，补回原件后无幽灵提交");

// 同一个改序现场分别从完整快照和增量重开。只放行其中一份，不重复外发。
const base = file("queue");
const replay = file("queue-replay");
const owner = { id: "reserved", owner: "worker" };
async function inspect() {
  const view = await host.manage("inspect", {});
  assert("queue" in view);
  return { queue: view.queue, usage: view.usage };
}
host = await openHost({ ...config, state: base });
let moved;
try {
  await host.manage("lease", { ...owner, op: "acquire", uses: { cpu: 1 } });
  await host.submitHeld("Q", { tasks: ["c", "d"].map(id => ({ id, run: { $job: id } })) });
  const { queue } = await inspect();
  const [first, second] = queue.entries.map(row => row.ref);
  assert(first && second);
  await host.manage("reorder", { revision: queue.revision, move: [{ target: second, before: first }] });
  moved = await inspect();
  assert.deepEqual(moved.queue.entries.map(row => row.ref?.id), ["d", "c"]);
  assert.deepEqual(moved.usage, { cpu: 1 });
  await cp(base, replay);
  await cp(base + ".journal", replay + ".journal", { recursive: true });
  assert((await readFile(await segment(replay), "utf8")).trimEnd().split("\n").length > 1);
} finally {
  await host.close();
}
assert.equal((await json(base)).format, 1);
assert.equal((await json(replay)).format, 2);
for (const state of [base, replay]) {
  host = await openHost({ ...config, state });
  try {
    assert.deepEqual(await inspect(), moved, "恢复应保留修订、位置、原身份及外部占用");
    if (state === replay) {
      const { submissionId } = await host.query("Q");
      await host.manage("lease", { ...owner, op: "release" });
      await host.manage("activate", { batchId: "Q", submissionId });
      await done(host, "Q");
      assert.deepEqual((await inspect()).usage, { cpu: 0 });
    }
  } finally {
    await host.close();
  }
}
assert.equal(await history(), "发a;发b;查17/2;发d;发c;");
console.log("完整快照与检查点加连续增量恢复同一修订、队序和占用，放行后仅执行 d、c 各一次");
