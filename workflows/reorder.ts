// node workflows/reorder.ts：临时宿主，以实际获配后的执行记录为准。
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
    plugins: { job: initial, dynamic: "./dynamic.mjs", ready: { module: "./ready.mjs", uses: { cpu: 1 } } },
  },
  catalog: { next: { ...initial, module: "./new.mjs", version: "2" } },
}));
await writeFile(file("job.mjs"), `
  import { appendFileSync } from "node:fs";
  export default id => {
    appendFileSync(new URL("ran", import.meta.url), id + ";");
    return id;
  };
`);
await writeFile(file("new.mjs"), 'import run from "./job.mjs"; export default id => run("new:" + id);');
await writeFile(file("gate.mjs"), "export const gate = Promise.withResolvers();");
await writeFile(file("ready.mjs"), 'import { gate } from "./gate.mjs"; export default () => { gate.resolve(); return true; };');
await writeFile(file("dynamic.mjs"), `
  import run from "./job.mjs";
  import { gate } from "./gate.mjs";
  import { once } from "node:events";
  export default async (id, ctx) => {
    await ctx.save(id);
    return execute(id, ctx);
  };
  export async function resume(id, ctx) {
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
  assert("orderRevision" in state);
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
const ref = (batchId: string, id: string) => ({ batchId, id });
const job = (id: string, label: string) => ({ id, run: { $job: label } });
const dynamic = (id: string, label: string) => ({ id, run: { $dynamic: label } });
const old = { tasks: [job("two", "A2"), dynamic("three", "A3")], schedule: { priority: 10 } };
const next = {
  tasks: [dynamic("one", "B1"), job("two", "B2"), job("three", "B3"), job("gate", "gate")],
  schedule: { relations: { two: { dependsOn: ["gate"] }, three: { dependsOn: ["gate"] } } },
};
const order = [ref("B", "one"), ref("B", "three"), ref("B", "two"), ref("B", "gate"), ref("A", "three")];
const waiting = (s: Awaited<ReturnType<typeof inspect>>) =>
  s.items.filter(r => r.request?.status === "pending").map(r => [r.request!.requestId, r.request!.deadline]).sort();
try {
  await host.submit("held", { tasks: [dynamic("one", "current")] });
  await until(s => s.items.some(r => r.request?.status === "granted"));
  await host.submit("A", old);
  await host.manage("register", { name: "job", alias: "next" });
  await host.submit("B", next);
  const before = await until(s => waiting(s).length === 2);
  const revision = before.orderRevision;
  const reorder = (order: { batchId: string; id: string }[]) => host.manage("reorder", { revision, order });
  await assert.rejects(reorder([...order, order[0]]), { statusCode: 400 });
  await assert.rejects(reorder([...order, ref("held", "one")]), { statusCode: 409 });
  await assert.rejects(reorder([ref("A", "missing")]), { statusCode: 404 });
  assert.deepEqual((await inspect()).order, []);
  const [first, second] = await Promise.allSettled([reorder(order), reorder(order.toReversed())]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  assert.equal(second.reason.statusCode, 409);
  const saved = await inspect();
  assert.equal(saved.orderRevision, revision + 1);
  assert.deepEqual(saved.order, order);
  assert.equal(saved.usage.gpu, 1);
  assert.deepEqual(waiting(saved), waiting(before));
  assert.deepEqual((await host.submit("A", old)).items.map(row => row.id), ["two", "three"]);
  await assert.rejects(host.submit("A", next), { statusCode: 409 });
  await host.close();
  host = await openHost(config);
  const restored = await until(s => waiting(s).length === 2);
  assert.deepEqual(restored.order, order);
  assert.equal(restored.orderRevision, saved.orderRevision);
  assert.deepEqual(waiting(restored), waiting(before));
  await assert.rejects(reorder([]), { statusCode: 409 });
  await host.control("held", "stop");
  await until(s => s.items.length === 7 && s.items.every(row => ["succeeded", "failed"].includes(row.status)));
  assert.equal(await readFile(file("ran"), "utf8"), "B1;new:gate;new:B3;new:B2;A3;A2;");
  assert.equal((await inspect()).usage.gpu, 0);
  await assert.rejects(host.manage("reorder", { revision: saved.orderRevision, order }), { statusCode: 409 });
  // 池在重开后的首个操作就被放开，原动态申请仍应先于低位初次票。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("C", { tasks: [job("one", "C1"), dynamic("two", "C2")] });
  await until(s => s.items.some(r => r.request?.requestId === "wait:C2" && r.request.status === "paused"));
  await host.manage("reorder", { revision: saved.orderRevision, order: [ref("C", "two")] });
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  await until(s => s.items.filter(r => r.batchId === "C" && r.status === "succeeded").length === 2);
  assert.match(await readFile(file("ran"), "utf8"), /C2;new:C1;$/);

  // 整批暂停后提交优先列表，动态申请与初次票都不应被改序隐式恢复。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("D", { tasks: [job("one", "D1"), dynamic("two", "D2")] });
  const paused = await until(s => s.items.some(r => r.request?.requestId === "wait:D2" && r.request.status === "paused"));
  await host.control("D", "pause");
  const reply = await host.manage("reorder", { revision: paused.orderRevision, order: [ref("D", "two"), ref("D", "one")] });
  assert("orderRevision" in reply);
  assert.equal(reply.orderRevision, paused.orderRevision + 1);
  await host.manage("resume-limit", { name: "gpu" });
  await host.submit("E", { tasks: [job("one", "E1")] });
  await until(s => s.items.some(r => r.batchId === "E" && r.status === "succeeded"));
  assert.equal((await host.query("D")).status, "paused");
  assert.match(await readFile(file("ran"), "utf8"), /C2;new:C1;new:E1;$/);
  await host.control("D", "resume");
  await until(s => s.items.filter(r => r.batchId === "D" && r.status === "succeeded").length === 2);
  assert.match(await readFile(file("ran"), "utf8"), /new:E1;D2;new:D1;$/);
  // 原申请接回需要另一项先运行；保护 GPU 时不得阻塞独立任务。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("F", { tasks: [job("one", "F1"), dynamic("two", "F2")] });
  const prior = await until(s => s.items.some(r => r.request?.requestId === "wait:F2" && r.request.status === "paused"));
  await host.manage("reorder", { revision: prior.orderRevision, order: [ref("F", "two")] });
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  await host.submit("independent", { run: { $ready: null } });
  await until(s => s.items.filter(r => r.batchId === "F" && r.status === "succeeded").length === 2);
  assert.match(await readFile(file("ran"), "utf8"), /F2;new:F1;$/);

  // 暂停期间前置结算。后继还没有初次票，恢复时也应先于已登记的普通项。
  await host.manage("pause-limit", { name: "gpu" });
  await host.submit("G", {
    tasks: [job("one", "G1"), job("two", "G2"), job("three", "G3"), job("gate", "G0")],
    schedule: { relations: { two: { observes: ["gate"] } } },
  });
  await host.control("G", "pause", "three");
  await host.control("G", "pause");
  const blocked = await inspect();
  await host.manage("reorder", { revision: blocked.orderRevision, order: [ref("G", "three"), ref("G", "two")] });
  await host.control("G", "stop", "gate");
  await until(s => s.items.some(row => row.batchId === "G" && row.id === "gate" && row.status === "stopped"));
  await host.close();
  host = await openHost(config);
  await host.manage("resume-limit", { name: "gpu" });
  await host.control("G", "resume");
  await until(s => s.items.filter(row => row.batchId === "G" && row.status === "succeeded").length === 2);
  assert.equal((await host.query("G")).items.find(row => row.id === "three")?.status, "paused");
  assert.match(await readFile(file("ran"), "utf8"), /new:G2;new:G1;$/);
  await host.control("G", "resume", "three");
  await until(s => s.items.some(row => row.batchId === "G" && row.id === "three" && row.status === "succeeded"));
  assert.match(await readFile(file("ran"), "utf8"), /new:G3;$/);

  // 同一池中既有初次票也有在等的动态申请。插队不能靠优先级或停整个池代替暂停范围。
  await host.manage("pause-limit", { name: "gpu" });
  const h = await host.submit("H", { tasks: [
    dynamic("one", "H1"), job("two", "H2"), job("three", "H3"), job("four", "H4"), dynamic("withdraw", "H5"), job("free", "free"),
  ] });
  const i = await host.submitHeld("I", { tasks: [job("first", "I1"), job("last", "I2")] });
  await host.control("I", "pause", "last");
  const preview = await until(s => s.items.filter(row => row.batchId === "H" && row.request?.status === "paused").length === 2);
  const items = ["two", "one", "three", "four", "withdraw"];
  const insert = {
    batchId: i.id, submissionId: i.submissionId, revision: preview.orderRevision,
    order: [ref("I", "first"), ...items.map(id => ref("H", id))],
    pause: { batchId: h.id, submissionId: h.submissionId, items },
  };
  const activate = (intent: typeof insert) => host.manage("activate", intent);
  await assert.rejects(activate({ ...insert, revision: insert.revision - 1 }), { statusCode: 409 });
  await assert.rejects(activate({ ...insert, pause: { ...insert.pause, submissionId: "stale" } }), { statusCode: 409 });
  await assert.rejects(activate({ ...insert, order: insert.order.slice(0, 2) }), { statusCode: 400 });
  assert.equal((await inspect()).orderRevision, insert.revision);
  assert.equal((await host.query("I")).activation?.status, "held");
  assert(!(await host.query("H")).items.some(row => row.status === "paused"));

  const committed = insert.revision + 1;
  for (const result of await Promise.all([activate(insert), activate(insert)])) {
    assert.partialDeepStrictEqual(result, { id: "I", activation: {
      status: "active", orderRevision: committed, pause: { ...insert.pause, status: "waiting" },
    } });
  }
  await host.control("H", "pause", "three");
  await host.control("H", "stop", "four");
  assert.deepEqual(await host.manage("cancel-usage", { id: "wait:H5" }), { id: "wait:H5", status: "cancelled" });
  await until(s => s.items.some(row => row.batchId === "H" && row.id === "withdraw" && row.status === "succeeded"));
  await host.control("H", "pause");
  const later = [ref("I", "first"), ref("H", "one"), ref("H", "two")];
  await host.manage("reorder", { revision: committed, order: later });
  await host.close();
  host = await openHost(config);
  await assert.rejects(activate({ ...insert, revision: committed + 1 }), { statusCode: 409 });
  await activate(insert);
  await host.control("H", "resume");
  await host.manage("resume-limit", { name: "gpu" });
  await until(s => s.items.some(row => row.batchId === "H" && row.id === "free" && row.status === "succeeded"));
  assert.match(await readFile(file("ran"), "utf8"), /new:I1;new:free;$/);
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
  assert.partialDeepStrictEqual(await inspect(), { orderRevision: committed + 1, order: later });
  await host.control("H", "resume");
  await until(s => s.items.filter(row => row.batchId === "H" && row.status === "succeeded").length === 4);
  assert.match(await readFile(file("ran"), "utf8"), /H1;new:H2;$/);
  assert.deepEqual((await host.query("H")).items.map(row => row.status), ["done", "done", "paused", "cancelled", "done", "done"]);
  await host.control("H", "resume", "three");
  await until(s => s.items.some(row => row.batchId === "H" && row.id === "three" && row.status === "succeeded"));
  assert.match(await readFile(file("ran"), "utf8"), /new:H3;$/);
  console.log(await readFile(file("ran"), "utf8"));
} finally {
  await host.close();
}
