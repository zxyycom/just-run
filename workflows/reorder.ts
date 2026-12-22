// node workflows/reorder.ts：临时宿主，以实际获配后的执行记录为准。
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { openHost } from "../src/host.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-order-"));
const file = (name: string) => join(lab.path, name);
process.env.JR_HOME = file("home");
const config = file("host.json");
const initial = { module: "./job.mjs", version: "1", uses: { gpu: 1 } };
await writeFile(config, JSON.stringify({
  state: "state.json", log: "events",
  init: {
    limits: { gpu: 1, cpu: 1 },
    plugins: {
      job: initial, dynamic: "./dynamic.mjs", ready: { module: "./ready.mjs", uses: { cpu: 1 } },
      shared: { module: "./shared.mjs", uses: { gpu: 1 } },
    },
  },
  catalog: { next: { ...initial, module: "./new.mjs", version: "2" } },
}));
await writeFile(file("job.mjs"), `
  import { runs } from "./gate.mjs";
  export default id => {
    runs.push(id);
    return id;
  };
`);
await writeFile(file("new.mjs"), 'import run from "./job.mjs"; export default id => run("new:" + id);');
await writeFile(file("shared.mjs"), 'export { default } from "./job.mjs"; export const key = id => id[0];');
await writeFile(file("gate.mjs"), `
  export const runs = [], starts = [], gate = Promise.withResolvers(), broken = Promise.withResolvers();
`);
const { runs, starts }: { runs: string[]; starts: string[] } = await import(pathToFileURL(file("gate.mjs")).href);
let checked = 0;
function dispatched(...expected: string[]) {
  // 逐段检查全部新增调用；只比对末尾会放过提前外发或重复执行。
  assert.deepEqual(runs.slice(checked), expected);
  checked = runs.length;
}
await writeFile(file("ready.mjs"), 'import { gate, broken } from "./gate.mjs"; export default id => { (id ? broken : gate).resolve(); return true; };');
await writeFile(file("dynamic.mjs"), `
  import run from "./job.mjs";
  import { gate, broken, starts } from "./gate.mjs";
  import { once } from "node:events";
  export default async (id, ctx) => {
    starts.push(id);
    await ctx.save(id);
    return execute(id, ctx);
  };
  export async function resume(id, ctx) {
    if (id === "broken") {
      if (!ctx.signal.aborted) await Promise.race([broken.promise, once(ctx.signal, "abort")]);
      throw new Error("原申请未接回");
    }
    if (id === "F2" && !ctx.signal.aborted) await Promise.race([gate.promise, once(ctx.signal, "abort")]);
    ctx.signal.throwIfAborted();
    return execute(id, ctx);
  }
  async function execute(id, ctx) {
    try {
      await ctx.requestUsage({ gpu: 1 }, { id: "wait:" + id, timeoutMs: 60000 });
    } catch (error) {
      if (error.code === "cancelled") return "withdrawn";
      throw error;
    }
    if (id === "current") {
      if (!ctx.signal.aborted) await once(ctx.signal, "abort");
      ctx.signal.throwIfAborted();
    }
    return run(id);
  }
  export function cancel() {}
`);

let host = await openHost(config);
async function inspect() {
  const state = await host.manage("inspect", {});
  assert("queue" in state);
  return state;
}
async function until(ready: (state: Awaited<ReturnType<typeof inspect>>) => boolean) {
  const signal = AbortSignal.timeout(5000);
  for (;;) {
    const state = await inspect();
    if (ready(state)) return state;
    await delay(5, undefined, { signal });
  }
}
type Inspection = Awaited<ReturnType<typeof inspect>>;
function ref(state: Inspection, batchId: string, id: string) {
  const found = state.queue.entries.find(row => row.ref?.batchId === batchId && row.ref.id === id);
  assert(found?.ref, batchId + "/" + id);
  return found.ref;
}
const order = (state: Inspection) => state.queue.entries.map(row => row.ref?.batchId + "/" + row.ref?.id);
function swap(state: Inspection, batchId: string) {
  return host.manage("reorder", { revision: state.queue.revision, move: [
    { target: ref(state, batchId, "two"), before: ref(state, batchId, "one") },
  ] });
}
const job = (id: string, label: string) => ({ id, run: { $job: label } });
const dynamic = (id: string, label: string) => ({ id, run: { $dynamic: label } });
const old = { tasks: [job("two", "A2"), dynamic("three", "A3")] };
const next = {
  tasks: [dynamic("one", "B1"), job("two", "B2"), job("three", "B3"), job("gate", "gate")],
  schedule: { relations: { two: { dependsOn: ["gate"] }, three: { dependsOn: ["gate"] } } },
};
const waiting = (s: Inspection) =>
  s.items.filter(r => r.request?.status === "pending").map(r => [r.request!.requestId, r.request!.deadline]).sort();
try {
  await host.submit("held", { tasks: [dynamic("one", "current")] });
  await until(s => s.items.some(r => r.request?.status === "granted"));
  await host.submit("A", old);
  await host.manage("register", { name: "job", alias: "next" });
  await host.submit("B", next);
  const before = await until(s => waiting(s).length === 2);
  const requests = waiting(before);
  assert.deepEqual(requests.map(([id]) => id), ["wait:A3", "wait:B1"]);
  assert(requests.every(([, deadline]) => typeof deadline === "number"));
  const { revision } = before.queue;
  const b = (id: string) => ref(before, "B", id);
  const anchor = ref(before, "A", "two");
  const move = [b("one"), b("gate"), b("three"), b("two"), ref(before, "A", "three")]
    .map(target => ({ target, before: anchor }));
  const reorder = (steps: typeof move) => host.manage("reorder", { revision, move: steps });
  const firstStep = move[0];
  await assert.rejects(host.manage("reorder", { revision, order: [] }), { statusCode: 400 });
  await assert.rejects(reorder([...move, firstStep]), { statusCode: 400 });
  await assert.rejects(reorder([{ ...firstStep, before: { ...anchor, submissionId: "stale" } }]), { statusCode: 409 });
  await assert.rejects(reorder([{ ...firstStep, before: { ...anchor, id: "missing" } }]), { statusCode: 404 });
  assert.equal(firstStep.target.kind, "usage");
  await assert.rejects(reorder([{ ...firstStep, target: { ...firstStep.target, requestId: "wrong" } }]), { statusCode: 409 });
  // B 的后继不能越过 gate。先做的合法移动也必须撤销。
  await assert.rejects(reorder([firstStep, { target: b("two"), before: b("gate") }]), { statusCode: 409 });
  const rejected = await inspect();
  assert.deepEqual(rejected.queue, before.queue);
  assert.deepEqual(rejected.usage, before.usage);
  assert.deepEqual(waiting(rejected), requests);
  const [first, second] = await Promise.allSettled([reorder(move), reorder([firstStep])]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  assert.equal(second.reason.statusCode, 409);
  const saved = await inspect();
  const expected = ["B/one", "B/gate", "B/three", "B/two", "A/three", "A/two"];
  assert.equal(saved.queue.revision, revision + 1);
  assert.deepEqual(order(saved), expected);
  assert.equal(saved.usage.gpu, 1);
  assert.deepEqual(waiting(saved), requests);
  assert.deepEqual((await host.submit("A", old)).items.map(row => row.id), ["two", "three"]);
  await assert.rejects(host.submit("A", next), { statusCode: 409 });
  await host.close();
  host = await openHost(config);
  const restored = await until(s => waiting(s).length === 2);
  assert.deepEqual(order(restored), expected);
  assert.deepEqual(restored.queue.entries.map(row => row.ref), saved.queue.entries.map(row => row.ref));
  assert.deepEqual(waiting(restored), requests);
  await assert.rejects(reorder(move), { statusCode: 409 });
  await host.control("held", "stop");
  await until(s => s.items.length === 7 && s.items.every(row => ["succeeded", "failed"].includes(row.status)));
  dispatched("B1", "new:gate", "new:B3", "new:B2", "A3", "A2");
  assert.equal((await inspect()).usage.gpu, 0);
  await assert.rejects(host.manage("reorder", { revision: saved.queue.revision, move }), { statusCode: 409 });
  // 池在重开后的首个操作就被放开，原动态申请仍应先于低位初次票。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("C", { tasks: [job("one", "C1"), dynamic("two", "C2")] });
  const c = await until(s => s.items.some(r => r.request?.requestId === "wait:C2" && r.request.status === "paused"));
  await swap(c, "C");
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  await until(s => s.items.filter(r => r.batchId === "C" && r.status === "succeeded").length === 2);
  dispatched("C2", "new:C1");

  // 整批暂停后移动位置，动态申请与初次票都不应被改序隐式恢复。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("D", { tasks: [job("one", "D1"), dynamic("two", "D2")] });
  await until(s => s.items.some(r => r.request?.requestId === "wait:D2" && r.request.status === "paused"));
  await host.control("D", "pause");
  const paused = await inspect();
  const reply = await swap(paused, "D");
  assert("queue" in reply);
  assert.equal(reply.queue.revision, paused.queue.revision + 1);
  await host.manage("resume-limit", { name: "gpu" });
  await host.submit("E", { tasks: [job("one", "E1")] });
  await until(s => s.items.some(r => r.batchId === "E" && r.status === "succeeded"));
  assert.equal((await host.query("D")).status, "paused");
  dispatched("new:E1");
  await host.control("D", "resume");
  await until(s => s.items.filter(r => r.batchId === "D" && r.status === "succeeded").length === 2);
  dispatched("D2", "new:D1");
  // 原申请接回需要另一项先运行；保护 GPU 时不得阻塞独立任务。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("F", { tasks: [job("one", "F1"), dynamic("two", "F2")] });
  const prior = await until(s => s.items.some(r => r.request?.requestId === "wait:F2" && r.request.status === "paused"));
  await swap(prior, "F");
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  await host.submit("independent", { run: { $ready: null } });
  await until(s => s.items.filter(r => r.batchId === "F" && r.status === "succeeded").length === 2);
  dispatched("F2", "new:F1");

  // 暂停期间前置结算。后继还没有初次票，恢复时也应先于已登记的普通项。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("G", {
    tasks: [job("one", "G1"), job("two", "G2"), job("three", "G3"), job("gate", "G0")],
    schedule: { relations: { two: { observes: ["gate"] } } },
  });
  await host.control("G", "pause", "three");
  await host.control("G", "pause");
  const blocked = await inspect();
  assert(!blocked.items.some(row => row.batchId === "G" && row.id === "two"));
  const g = (id: string) => ref(blocked, "G", id);
  await assert.rejects(host.manage("reorder", { revision: blocked.queue.revision,
    move: [{ target: g("two"), before: g("gate") }] }), { statusCode: 409 });
  await host.manage("reorder", { revision: blocked.queue.revision,
    move: ["three", "gate", "two"].map(id => ({ target: g(id), before: g("one") })) });
  await host.control("G", "stop", "gate");
  await until(s => s.items.some(row => row.batchId === "G" && row.id === "gate" && row.status === "stopped"));
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  await host.control("G", "resume");
  await until(s => s.items.filter(row => row.batchId === "G" && row.status === "succeeded").length === 2);
  assert.equal((await host.query("G")).items.find(row => row.id === "three")?.status, "paused");
  dispatched("new:G2", "new:G1");
  await host.control("G", "resume", "three");
  await until(s => s.items.some(row => row.batchId === "G" && row.id === "three" && row.status === "succeeded"));
  dispatched("new:G3");

  // 同一池中既有初次票也有在等的动态申请。插队不能靠改序或停整个池代替暂停范围。
  await host.manage("pause-limit", { name: "gpu" });
  const h = await host.submit("H", { tasks: [
    dynamic("one", "H1"), job("two", "H2"), job("three", "H3"), job("four", "H4"), dynamic("withdraw", "H5"), job("free", "free"),
  ] });
  const i = await host.submitHeld("I", { tasks: [job("first", "I1"), job("last", "I2")] });
  await host.control("I", "pause", "last");
  const preview = await until(s => s.items.filter(row => row.batchId === "H" && row.request?.status === "paused").length === 2);
  const items = ["two", "one", "three", "four", "withdraw"];
  const insert = {
    batchId: i.id, submissionId: i.submissionId, revision: preview.queue.revision,
    move: [{ target: ref(preview, "I", "first"), before: ref(preview, "H", "two") }],
    pause: { batchId: h.id, submissionId: h.submissionId, items },
  };
  const activate = (intent: typeof insert) => host.manage("activate", intent);
  await assert.rejects(activate({ ...insert, revision: insert.revision - 1 }), { statusCode: 409 });
  await assert.rejects(activate({ ...insert, pause: { ...insert.pause, submissionId: "stale" } }), { statusCode: 409 });
  await assert.rejects(activate({ ...insert, move: [] }), { statusCode: 400 });
  await assert.rejects(activate({ ...insert, move: [{ ...insert.move[0],
    before: { ...insert.move[0].before, key: "wrong" } }] }), { statusCode: 409 });
  assert.deepEqual((await inspect()).queue, preview.queue);
  assert.equal((await host.query("I")).activation?.status, "held");
  assert(!(await host.query("H")).items.some(row => row.status === "paused"));

  const committed = insert.revision + 1;
  for (const result of await Promise.all([activate(insert), activate(insert)])) {
    assert.partialDeepStrictEqual(result, { id: "I", activation: {
      status: "active", queueRevision: committed, pause: { ...insert.pause, status: "waiting" },
    } });
  }
  await host.control("H", "pause", "three");
  await host.control("H", "stop", "four");
  assert.deepEqual(await host.manage("cancel-usage", { id: "wait:H5" }), { id: "wait:H5", status: "cancelled" });
  await until(s => s.items.some(row => row.batchId === "H" && row.id === "withdraw" && row.status === "succeeded"));
  await host.control("H", "pause");
  const later = await inspect();
  await host.manage("reorder", { revision: later.queue.revision, move: [
    { target: ref(later, "H", "one"), after: ref(later, "I", "first") },
  ] });
  await host.close();
  host = await openHost(config);
  await assert.rejects(activate({ ...insert, revision: committed + 1 }), { statusCode: 409 });
  await activate(insert);
  await host.control("H", "resume");
  await host.manage("resume-limit", { name: "gpu" });
  await until(s => s.items.some(row => row.batchId === "H" && row.id === "free" && row.status === "succeeded"));
  dispatched("new:I1", "new:free");
  assert.partialDeepStrictEqual(await host.query("H"), { items: [{ id: "one", status: "paused", pausedBy: ["I"] }] });
  // 停掉插队批最后一项也是结算。自动回接不能解掉后加的整批暂停，手动整批恢复也要保留逐项暂停。
  await host.control("H", "pause");
  await host.control("I", "stop", "last");
  await host.close();
  host = await openHost(config);
  const returned = await host.query("H");
  assert.deepEqual(returned.items.map(row => row.status), ["paused", "paused", "paused", "cancelled", "done", "done"]);
  assert.partialDeepStrictEqual(returned.items[4], { result: "withdrawn" });
  assert.partialDeepStrictEqual(await activate(insert), { activation: { pause: { status: "released" } } });
  assert.deepEqual(order(await inspect()), ["H/one", "H/two", "H/three"]);
  await host.control("H", "resume");
  await until(s => s.items.filter(row => row.batchId === "H" && row.status === "succeeded").length === 4);
  dispatched("H1", "new:H2");
  assert.deepEqual((await host.query("H")).items.map(row => row.status), ["done", "done", "paused", "cancelled", "done", "done"]);
  await host.control("H", "resume", "three");
  await until(s => s.items.some(row => row.batchId === "H" && row.id === "three" && row.status === "succeeded"));
  dispatched("new:H3");
  // 同键的两批只有一个真实位置。仅激活并移动，不加等待；重开后共享调用只进一次插件。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("owner", { run: { $shared: "S1" } });
  const other = await host.submit("other", { run: { $shared: "S2" } });
  const j = await host.submitHeld("J", { tasks: [job("first", "J1")] });
  const shared = await until(s => s.queue.entries.length === 2);
  assert.deepEqual(order(shared), ["owner/default", "J/first"]);
  const target = ref(shared, "J", "first"), owner = ref(shared, "owner", "default");
  const combine = { batchId: j.id, submissionId: j.submissionId, revision: shared.queue.revision };
  await assert.rejects(host.manage("activate", { ...combine, move: [
    { target, before: { ...owner, batchId: other.id, submissionId: other.submissionId } },
  ] }), { statusCode: 409 });
  await host.manage("activate", { ...combine, move: [{ target, before: owner }] });
  await host.close();
  host = await openHost(config);
  assert.deepEqual(order(await inspect()), ["J/first", "owner/default"]);
  await host.manage("resume-limit", { name: "gpu" });
  await until(s => s.items.some(row => row.batchId === "owner" && row.status === "succeeded"));
  assert.partialDeepStrictEqual(await host.query("other"), { status: "done", items: [{ result: "S1" }] });
  dispatched("new:J1", "S1");

  // 多个业务前置合并为同一张初次票，移动不能跨过仍有效的前置。
  await host.manage("pause-limit", { name: "gpu" });
  const sharedJob = (id: string, label: string) => ({ id, run: { $shared: label } });
  await host.submit("K", {
    tasks: [sharedJob("one", "K1"), sharedJob("two", "K2"), job("after", "must-not-run"),
      job("both", "both"), job("observe", "observe")],
    schedule: { relations: {
      after: { dependsOn: ["two"] }, both: { observes: ["one", "two"] }, observe: { observes: ["two"] },
    } },
  });
  await host.submit("L", { tasks: [sharedJob("alias", "K3"), job("after", "cross")],
    schedule: { relations: { after: { dependsOn: ["alias"] } } } });
  await host.control("K", "pause", "observe");
  await until(s => s.queue.entries.length === 5);
  await host.close();
  host = await openHost(config);
  const merged = await inspect();
  const beforeOwner = (s: Inspection, batchId: string, id: string) => host.manage("reorder", {
    revision: s.queue.revision, move: [{ target: ref(s, batchId, id), before: ref(s, "K", "one") }],
  });
  for (const batch of ["K", "L"]) await assert.rejects(beforeOwner(merged, batch, "after"), { statusCode: 409 });
  assert.deepEqual((await inspect()).queue, merged.queue);
  await host.control("K", "stop", "two");
  const detached = await until(s => !order(s).includes("K/after"));
  await assert.rejects(beforeOwner(detached, "K", "both"), { statusCode: 409 });
  await beforeOwner(detached, "K", "observe");
  await host.control("K", "resume", "observe");
  await host.manage("resume-limit", { name: "gpu" });
  await until(s => !s.queue.entries.length && !s.usage.gpu);
  dispatched("new:observe", "K1", "new:both", "new:cross");

  // resume 未接回原申请就失败：不预扣，也不能在交接期间被同池低位请求抢走份额。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("lost", { tasks: [job("one", "backup"), dynamic("two", "broken")] });
  const queued = await until(s => s.items.some(r => r.request?.requestId === "wait:broken" && r.request.status === "paused"));
  const original = queued.items.find(r => r.request?.requestId === "wait:broken")!.request!;
  await swap(queued, "lost");
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  const reconnect = await inspect();
  assert.deepEqual(order(reconnect), ["lost/two", "lost/one"]);
  assert(reconnect.queue.entries[0].reasons.some(reason => reason.kind === "delivery"));
  assert.equal(reconnect.usage.gpu, 0);
  await host.submit("interrupt", { run: { $ready: true } });
  const lost = await until(s => s.items.some(r => r.batchId === "lost" && r.id === "one" && r.status === "succeeded"));
  assert.equal((await host.query("lost")).items.find(item => item.id === "two")?.status, "unconfirmed");
  assert.equal(lost.usage.gpu, 0);
  assert.partialDeepStrictEqual(lost.items.find(r => r.request?.requestId === original.requestId)?.request,
    { status: "paused", deadline: original.deadline });
  assert.deepEqual(await host.manage("cancel-usage", { id: original.requestId }), { id: original.requestId, status: "cancelled" });
  dispatched("new:backup");
  assert.deepEqual(starts.toSorted(), ["A3", "B1", "C2", "D2", "F2", "H1", "H5", "broken", "current"],
    "动态申请移位或重开后，只能接回原执行，不能重新进入动作");
  console.log(runs.join(";"));
} finally {
  await host.close();
}
