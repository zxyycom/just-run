import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { hostFixture, type Host } from "../support/host.ts";
import { inspect, inspectUntil, type Inspection } from "./support/host.ts";
import { reset, runs, starts } from "./support/reorder/trace.ts";

const jobs = join(import.meta.dirname, "support/reorder/jobs.ts");
const sharedJobs = join(import.meta.dirname, "support/reorder/shared.ts");

async function scenario(t: TestContext) {
  const { put, open } = await hostFixture(t);
  const initial = { module: jobs + "#run", version: "1", uses: { gpu: 1 } };
  await put("host.json", {
    state: "state", log: "events",
    init: {
      limits: { gpu: 1, cpu: 1 },
      plugins: {
        job: initial, dynamic: jobs, ready: { module: jobs + "#ready", uses: { cpu: 1 } },
        shared: { module: sharedJobs, uses: { gpu: 1 } },
      },
    },
    catalog: { next: { ...initial, module: jobs + "#next", version: "2" } },
  });
  reset();
  return open;
}

function ref(state: Inspection, batchId: string, id: string) {
  const found = state.queue.entries.find(row => row.ref?.batchId === batchId && row.ref.id === id);
  assert(found?.ref, batchId + "/" + id);
  return found.ref;
}
const order = (state: Inspection) => state.queue.entries.map(row => row.ref?.batchId + "/" + row.ref?.id);
function swap(host: Host, state: Inspection, batchId: string) {
  return host.manage("reorder", { revision: state.queue.revision, move: [
    { target: ref(state, batchId, "two"), before: ref(state, batchId, "one") },
  ] });
}
const job = (id: string, label: string) => ({ id, run: { $job: label } });
const dynamic = (id: string, label: string) => ({ id, run: { $dynamic: label } });
const waiting = (s: Inspection) => s.items.flatMap(({ request }) =>
  request?.status === "pending" ? [{ id: request.requestId, deadline: request.deadline }] : []
).sort((a, b) => a.id.localeCompare(b.id));

test("跨批改序：冲突整组回退，同修订只有一份生效，重启保留申请身份、期限和冻结版本", async t => {
  const open = await scenario(t);
  let host = await open();
  const old = { tasks: [job("two", "A2"), dynamic("three", "A3")] };
  const next = {
    tasks: [dynamic("one", "B1"), job("two", "B2"), job("three", "B3"), job("gate", "gate")],
    schedule: { relations: { two: { dependsOn: ["gate"] }, three: { dependsOn: ["gate"] } } },
  };
  await host.submit("held", { tasks: [dynamic("one", "current")] });
  await inspectUntil(host, s => s.items.some(r => r.request?.status === "granted"));
  await host.submit("A", old);
  await host.manage("register", { name: "job", alias: "next" });
  await host.submit("B", next);
  const before = await inspectUntil(host, s => waiting(s).length === 2);
  const requests = waiting(before);
  assert.deepEqual(requests.map(({ id }) => id), ["wait:A3", "wait:B1"]);
  assert(requests.every(({ deadline }) => typeof deadline === "number"));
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
  const rejected = await inspect(host);
  assert.deepEqual(rejected.queue, before.queue);
  assert.deepEqual(rejected.usage, before.usage);
  assert.deepEqual(waiting(rejected), requests);
  const [first, second] = await Promise.allSettled([reorder(move), reorder([firstStep])]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  assert.equal(second.reason.statusCode, 409);
  const saved = await inspect(host);
  const expected = ["B/one", "B/gate", "B/three", "B/two", "A/three", "A/two"];
  assert.notEqual(saved.queue.revision, revision);
  assert.deepEqual(order(saved), expected);
  assert.equal(saved.usage.gpu, 1);
  assert.deepEqual(waiting(saved), requests);
  assert.deepEqual((await host.submit("A", old)).items.map(row => row.id), ["two", "three"]);
  await assert.rejects(host.submit("A", next), { statusCode: 409 });
  host = await open();
  const restored = await inspectUntil(host, s => waiting(s).length === 2);
  assert.deepEqual(restored.queue.entries.map(row => row.ref), saved.queue.entries.map(row => row.ref));
  assert.deepEqual(waiting(restored), requests);
  // 用仍能改变位置的反向请求，避免把空移动产生的 409 当成过期修订保护。
  await assert.rejects(reorder([{ target: anchor, before: firstStep.target }]), { statusCode: 409 });
  await host.control("held", "stop");
  await inspectUntil(host, s => s.usage.gpu === 0 && !s.queue.entries.length);
  assert.equal((await host.query("A")).status, "done");
  assert.equal((await host.query("B")).status, "done");
  assert.deepEqual(runs, ["B1", "new:gate", "new:B3", "new:B2", "A3", "A2"]);
  assert.deepEqual(starts.toSorted(), ["A3", "B1", "current"]);
  assert.equal((await inspect(host)).usage.gpu, 0);
  await assert.rejects(host.manage("reorder", { revision: saved.queue.revision, move }), { statusCode: 409 });
});

test("改序不解除整批暂停，其他批次可补位，恢复后动态项先获配", async t => {
  const open = await scenario(t);
  const host = await open();
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("D", { tasks: [job("one", "D1"), dynamic("two", "D2")] });
  await inspectUntil(host, s => s.items.some(r => r.request?.requestId === "wait:D2" && r.request.status === "paused"));
  await host.control("D", "pause");
  const paused = await inspect(host);
  const reply = await swap(host, paused, "D");
  assert("queue" in reply);
  assert.notEqual(reply.queue.revision, paused.queue.revision);
  await host.manage("resume-limit", { name: "gpu" });
  await host.submit("E", { tasks: [job("one", "E1")] });
  await inspectUntil(host, s => s.items.some(r => r.batchId === "E" && r.status === "succeeded"));
  assert.equal((await host.query("D")).status, "paused");
  assert.deepEqual(runs, ["E1"]);
  await host.control("D", "resume");
  await inspectUntil(host, s => s.items.filter(r => r.batchId === "D" && r.status === "succeeded").length === 2);
  assert.deepEqual(runs, ["E1", "D2", "D1"]);
  assert.deepEqual(starts, ["D2"]);
});

test("重开后立即恢复额度，独立池可接回原申请，同池后项不得抢先", async t => {
  const open = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("F", { tasks: [job("one", "F1"), dynamic("two", "F2")] });
  const prior = await inspectUntil(host, s => s.items.some(r => r.request?.requestId === "wait:F2" && r.request.status === "paused"));
  await swap(host, prior, "F");
  host = await open();
  await host.manage("resume-limit", { name: "gpu" });
  await host.submit("independent", { run: { $ready: false } });
  await inspectUntil(host, s => s.items.filter(r => r.batchId === "F" && r.status === "succeeded").length === 2);
  assert.deepEqual(runs, ["F2", "F1"]);
  assert.deepEqual(starts, ["F2"]);
});

test("暂停期间观察的前置被停止，重开按新位置获配并保留逐项暂停", async t => {
  const open = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("G", {
    tasks: [job("one", "G1"), job("two", "G2"), job("three", "G3"), job("gate", "G0")],
    schedule: { relations: { two: { observes: ["gate"] } } },
  });
  await host.control("G", "pause", "three");
  await host.control("G", "pause");
  const blocked = await inspect(host);
  assert(!blocked.items.some(row => row.batchId === "G" && row.id === "two"));
  const g = (id: string) => ref(blocked, "G", id);
  await assert.rejects(host.manage("reorder", { revision: blocked.queue.revision,
    move: [{ target: g("two"), before: g("gate") }] }), { statusCode: 409 });
  await host.manage("reorder", { revision: blocked.queue.revision,
    move: ["three", "gate", "two"].map(id => ({ target: g(id), before: g("one") })) });
  await host.control("G", "stop", "gate");
  await inspectUntil(host, s => s.items.some(row => row.batchId === "G" && row.id === "gate" && row.status === "stopped"));
  host = await open();
  await host.manage("resume-limit", { name: "gpu" });
  await host.control("G", "resume");
  await inspectUntil(host, s => s.items.filter(row => row.batchId === "G" && row.status === "succeeded").length === 2);
  assert.equal((await host.query("G")).items.find(row => row.id === "three")?.status, "paused");
  assert.deepEqual(runs, ["G2", "G1"]);
  await host.control("G", "resume", "three");
  await inspectUntil(host, s => s.items.some(row => row.batchId === "G" && row.id === "three" && row.status === "succeeded"));
  assert.deepEqual(runs, ["G2", "G1", "G3"]);
});

test("插队重放不覆盖后续改序、暂停、停止或撤销，结算仅解除自己的暂停", async t => {
  const open = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "gpu" });
  const h = await host.submit("H", { tasks: [
    dynamic("one", "H1"), job("two", "H2"), job("three", "H3"), job("four", "H4"), dynamic("withdraw", "H5"), job("free", "free"),
  ] });
  const i = await host.submitHeld("I", { tasks: [job("first", "I1"), job("last", "I2")] });
  await host.control("I", "pause", "last");
  const preview = await inspectUntil(host, s => s.items.filter(row => row.batchId === "H" && row.request?.status === "paused").length === 2);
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
  assert.deepEqual((await inspect(host)).queue, preview.queue);
  assert.equal((await host.query("I")).activation?.status, "held");
  assert(!(await host.query("H")).items.some(row => row.status === "paused"));

  const replies = await Promise.all([activate(insert), activate(insert)]);
  // 新调用登记也会推进当前修订；重放须返回激活当时保存的修订。
  const activation = (await host.query("I")).activation;
  assert(activation?.status === "active" && activation.pause);
  const committed = activation.queueRevision;
  assert(committed > insert.revision);
  for (const result of replies) {
    assert.partialDeepStrictEqual(result, { id: "I", activation: {
      status: "active", queueRevision: committed, pause: { ...insert.pause, status: "waiting" },
    } });
  }
  await host.control("H", "pause", "three");
  await host.control("H", "stop", "four");
  assert.deepEqual(await host.manage("cancel-usage", { id: "wait:H5" }), { id: "wait:H5", status: "cancelled" });
  await inspectUntil(host, s => s.items.some(row => row.batchId === "H" && row.id === "withdraw" && row.status === "succeeded"));
  await host.control("H", "pause");
  const later = await inspect(host);
  await host.manage("reorder", { revision: later.queue.revision, move: [
    { target: ref(later, "H", "one"), after: ref(later, "I", "first") },
  ] });
  host = await open();
  await assert.rejects(activate({ ...insert, revision: committed + 1 }), { statusCode: 409 });
  await activate(insert);
  await host.control("H", "resume");
  await host.manage("resume-limit", { name: "gpu" });
  await inspectUntil(host, s => s.items.some(row => row.batchId === "H" && row.id === "free" && row.status === "succeeded"));
  assert.deepEqual(runs, ["I1", "free"]);
  assert.partialDeepStrictEqual(await host.query("H"), { items: [{ id: "one", status: "paused", pausedBy: ["I"] }] });
  // 停掉插队批最后一项也是结算。自动回接不能解掉后加的整批暂停，手动整批恢复也要保留逐项暂停。
  await host.control("H", "pause");
  await host.control("I", "stop", "last");
  host = await open();
  const returned = await host.query("H");
  assert.deepEqual(returned.items.map(row => row.status), ["paused", "paused", "paused", "cancelled", "done", "done"]);
  assert.partialDeepStrictEqual(returned.items[4], { result: "withdrawn" });
  assert.partialDeepStrictEqual(await activate(insert), { activation: { pause: { status: "released" } } });
  assert.deepEqual(order(await inspect(host)), ["H/one", "H/two", "H/three"]);
  await host.control("H", "resume");
  await inspectUntil(host, s => s.items.filter(row => row.batchId === "H" && row.status === "succeeded").length === 4);
  assert.deepEqual(runs, ["I1", "free", "H1", "H2"]);
  assert.deepEqual((await host.query("H")).items.map(row => row.status), ["done", "done", "paused", "cancelled", "done", "done"]);
  await host.control("H", "resume", "three");
  await inspectUntil(host, s => s.items.some(row => row.batchId === "H" && row.id === "three" && row.status === "succeeded"));
  assert.deepEqual(runs, ["I1", "free", "H1", "H2", "H3"]);
  assert.deepEqual(starts.toSorted(), ["H1", "H5"]);
});

test("同键等待者没有独立位置，激活只改序，重开后共享调用只进一次插件", async t => {
  const open = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("owner", { run: { $shared: "S1" } });
  const other = await host.submit("other", { run: { $shared: "S2" } });
  const j = await host.submitHeld("J", { tasks: [job("first", "J1")] });
  const shared = await inspectUntil(host, s => s.queue.entries.length === 2);
  assert.deepEqual(order(shared), ["owner/default", "J/first"]);
  const target = ref(shared, "J", "first"), owner = ref(shared, "owner", "default");
  const combine = { batchId: j.id, submissionId: j.submissionId, revision: shared.queue.revision };
  await assert.rejects(host.manage("activate", { ...combine, move: [
    { target, before: { ...owner, batchId: other.id, submissionId: other.submissionId } },
  ] }), { statusCode: 409 });
  await host.manage("activate", { ...combine, move: [{ target, before: owner }] });
  host = await open();
  assert.deepEqual(order(await inspect(host)), ["J/first", "owner/default"]);
  await host.manage("resume-limit", { name: "gpu" });
  await inspectUntil(host, s => s.items.some(row => row.batchId === "owner" && row.status === "succeeded"));
  assert.partialDeepStrictEqual(await host.query("other"), { status: "done", items: [{ result: "S1" }] });
  assert.deepEqual(runs, ["J1", "S1"]);
});

test("同键前置合并与退出：跨批依赖和仍有效的观察边均不得被越过", async t => {
  const open = await scenario(t);
  let host = await open();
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
  await inspectUntil(host, s => s.queue.entries.length === 5);
  host = await open();
  const merged = await inspect(host);
  const beforeOwner = (s: Inspection, batchId: string, id: string) => host.manage("reorder", {
    revision: s.queue.revision, move: [{ target: ref(s, batchId, id), before: ref(s, "K", "one") }],
  });
  for (const batch of ["K", "L"]) await assert.rejects(beforeOwner(merged, batch, "after"), { statusCode: 409 });
  assert.deepEqual((await inspect(host)).queue, merged.queue);
  await host.control("K", "stop", "two");
  const detached = await inspectUntil(host, s => !order(s).includes("K/after"));
  await assert.rejects(beforeOwner(detached, "K", "both"), { statusCode: 409 });
  await beforeOwner(detached, "K", "observe");
  await host.control("K", "resume", "observe");
  await host.manage("resume-limit", { name: "gpu" });
  await inspectUntil(host, s => !s.queue.entries.length && !s.usage.gpu);
  assert.deepEqual(runs, ["observe", "K1", "both", "cross"]);
});

test("原申请接回失败：交接期间不预扣，不允许同池抢占，失败后可补位", async t => {
  const open = await scenario(t);
  let host = await open();
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("lost", { tasks: [job("one", "backup"), dynamic("two", "broken")] });
  const queued = await inspectUntil(host, s => s.items.some(r => r.request?.requestId === "wait:broken" && r.request.status === "paused"));
  const original = queued.items.find(r => r.request?.requestId === "wait:broken")?.request;
  assert(original && typeof original.deadline === "number");
  await swap(host, queued, "lost");
  host = await open();
  await host.manage("resume-limit", { name: "gpu" });
  const reconnect = await inspect(host);
  assert.deepEqual(order(reconnect), ["lost/two", "lost/one"]);
  assert(reconnect.queue.entries[0].reasons.some(reason => reason.kind === "delivery"));
  assert.equal(reconnect.usage.gpu, 0);
  await host.submit("interrupt", { run: { $ready: true } });
  const lost = await inspectUntil(host, s => s.items.some(r => r.batchId === "lost" && r.id === "one" && r.status === "succeeded"));
  assert.equal((await host.query("lost")).items.find(item => item.id === "two")?.status, "unconfirmed");
  assert.equal(lost.usage.gpu, 0);
  assert.partialDeepStrictEqual(lost.items.find(r => r.request?.requestId === original.requestId)?.request,
    { status: "paused", deadline: original.deadline });
  assert.deepEqual(await host.manage("cancel-usage", { id: original.requestId }), { id: original.requestId, status: "cancelled" });
  assert.deepEqual(runs, ["backup"]);
  assert.deepEqual(starts, ["broken"]);
});
