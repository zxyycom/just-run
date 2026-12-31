import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { openHost } from "../../plugins/service/host/host.ts";
import { object } from "../../plugins/contracts/model.ts";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";

const first = `
  import { appendFileSync } from "node:fs";
  import { once } from "node:events";
  const log = text => appendFileSync(new URL("events", import.meta.url), text + ";");
  export default async (input, ctx) => {
    log("发" + input);
    if (input === "a") {
      await ctx.save({ upstream: "17" });
      ctx.report(1); ctx.report(2);
      process.emit("jr-fixture-reported");
      if (!ctx.signal.aborted) await once(ctx.signal, "abort");
      ctx.signal.throwIfAborted();
    }
    return "v1:" + input;
  };
  export function resume({ upstream }) { log("查" + upstream); return "原单" + upstream; }
  export function cancel() { log("取消"); }
`;

async function jobs(t: TestContext) {
  const { file, put, open, close } = await hostFixture(t);
  const config = file("host.json");
  const initial = { module: "./first.mjs", version: "1", uses: { cpu: 1 }, slots: ["/from"] };
  await put("host.json", {
    state: "./state.json", log: ".", // 故意使日志写入失败
    init: { plugins: { job: initial, echo: "./echo.mjs" }, limits: { cpu: 1 } },
    catalog: { next: { ...initial, module: "./second.mjs", version: "2" } },
  });
  await put("first.mjs", first);
  await put("second.mjs", "export default value => 'v2:' + value;");
  await put("echo.mjs", `
    let runs = 0;
    export const key = x => x;
    export default (x, ctx) => { ctx.report(x); return ++runs; };
  `);
  const events = await put("events", "");
  const history = () => readFile(events, "utf8");
  return { state: file("state.json"), config, history, open, close };
}

type View = Awaited<ReturnType<Host["query"]>>;
function wait(host: Host, id: string, ready: (view: View) => boolean = v => v.status === "done") {
  return waitForReceipt(host, id, ready);
}

function reported() {
  return once(process, "jr-fixture-reported", { signal: AbortSignal.timeout(5000) });
}

test("宿主独占状态；公开槽位可查，批中存在未绑定动作时整批拒绝", async t => {
  const { config, open, close, history } = await jobs(t);
  const host = await open();
  let duplicate: Host | undefined;
  try {
    await assert.rejects(async () => { duplicate = await openHost(config); }, /独占/);
  } finally {
    await duplicate?.close();
  }
  assert.deepEqual(await host.slots(), { job: ["/from"], echo: [] });
  const before = await host.batchEventTail();
  await assert.rejects(host.submit("a".repeat(129), { run: { $job: "b" } }), { statusCode: 400 });
  await assert.rejects(host.submit("bad", { tasks: [
    { id: "a", run: { $job: "a" } }, { id: "b", run: { $absent: "b" } },
  ] }), { statusCode: 400 });
  assert.deepEqual(await host.batchEventTail(), before);
  assert.equal((await host.list(0, 1)).total, 0);
  await close();
  assert.equal(await history(), "");
});

test("观察者失败不影响并发同号接管，换内容不能覆盖或再发单", async t => {
  const { open, history } = await jobs(t);
  const host = await open();
  const events: string[] = [];
  const { cursor: after } = await host.batchEventTail();
  host.subscribe(({ kind }) => { events.push(kind); throw new Error("模拟观察者失败"); });
  const request = { run: { $job: "same" } };
  const [a, b] = await Promise.all([host.submit("old", request), host.submit("old", request)]);
  assert(a.submissionId);
  assert.equal(a.submissionId, b.submissionId);
  await assert.rejects(host.submit("old", { run: { $job: "x" } }), { statusCode: 409 });
  await wait(host, "old");
  assert(events.includes("submit"));
  assert.deepEqual((await host.batchEvents({ after })).items.map(row => [row.kind, row.submissionId]),
    [["accepted", a.submissionId], ["settled", a.submissionId]], "通知和诊断日志失败不影响续查");
  assert.equal(await history(), "发same;");
});

const request = { tasks: ["a", "b"].map(id => ({ id, run: { $job: id } })) };

test("周期进度不泄露接续信息；并发暂停在整批恢复和重启后仍生效", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { open } = await jobs(t);
  let host = await open();
  await Promise.all([reported(), host.submit("old", request)]);
  const view = await host.query("old");
  assert.equal(view.items[1].status, "queued");
  assert.equal(view.items[0].progress, undefined, "普通进度等待周期提交");
  assert(!JSON.stringify(view).includes("upstream"));
  // 同一轮触发周期保存和强制暂停。更新不得被较旧的进度快照覆盖。
  t.mock.timers.tick(1000);
  const paused = await host.control("old", "pause", "b");
  assert.equal(paused.items[0].progress, 2);
  assert(!JSON.stringify(paused).includes("upstream"), "公开进度入库后也不得夹带接续凭据");
  assert.equal(paused.items[1].status, "paused");
  await host.control("old", "pause");
  const resumed = await host.control("old", "resume");
  assert.equal(resumed.items[1].status, "paused", "整批恢复应保留单独暂停的项");
  host = await open();
  assert.equal((await host.query("old")).items[1].status, "paused");
});

for (const fault of ["缺少原调用", "完成结果错配"]) {
  test("快照摘要有效但" + fault + "时拒绝恢复，保留原件且不重新派发", async t => {
    const { open, close, state, history } = await jobs(t);
    const host = await open();
    const running = fault === "缺少原调用";
    const input = running ? "a" : "b";
    await Promise.all([running && reported(), host.submit("old", { run: { $job: input } })]);
    if (!running) await wait(host, "old");
    await close();

    const saved: unknown = JSON.parse(await readFile(state, "utf8"));
    assert(object(saved) && object(saved.data));
    const { data } = saved;
    if (running) data.calls = [];
    else {
      assert(Array.isArray(data.batches));
      const batch: unknown = data.batches[0];
      assert(object(batch) && Array.isArray(batch.items) && object(batch.items[0]));
      batch.items[0].outcome = { status: "done", result: "别人的结果" };
    }
    saved.checksum = hash("sha256", JSON.stringify(data));
    const content = JSON.stringify(saved);
    await writeFile(state, content);
    await assert.rejects(open(), running ? /票据.*缺少.*原调用/ : /完成回执.*原调用/);
    assert.equal(await readFile(state, "utf8"), content);
    assert.equal(await history(), "发" + input + ";");
  });
}

test("切版重启后续查、排队和重跑仍走原版本；新单改用新绑定，卸载不丢结果", async t => {
  const { open, close, history } = await jobs(t);
  let host = await open();
  await Promise.all([reported(), host.submit("old", request)]);
  await host.control("old", "pause", "b");
  await host.manage("register", { name: "job", alias: "next" });
  await host.manage("pause-limit", { name: "cpu" });
  await close();
  assert.equal(await history(), "发a;");
  host = await open();
  await wait(host, "old", v => v.items[0].status === "done");
  assert.equal(await history(), "发a;查17;");
  assert.equal((await host.query("old")).status, "paused");
  const expanded = await host.manage("set-limit", { name: "cpu", value: 2 });
  assert.partialDeepStrictEqual(expanded, { limits: { cpu: 2 }, pausedLimits: ["cpu"] });
  await host.submit("new", { run: { $job: "d" } });
  await wait(host, "new", v => v.items[0].reasons.some(reason => reason.name === "cpu" && reason.limit === 2 && reason.paused));
  await host.manage("resume-limit", { name: "cpu" });
  const next = await wait(host, "new");
  assert.deepEqual(next.items.map(i => "result" in i && i.result), ["v2:d"]);
  await host.control("old", "resume", "b");
  const old = await wait(host, "old");
  assert.deepEqual(old.items.map(i => "result" in i && i.result), ["原单17", "v1:b"]);
  assert.equal(await history(), "发a;查17;发b;");
  const { cursor: after } = await host.batchEventTail();
  const repeat = await host.control("old", "rerun", "b");
  assert.notEqual(repeat.id, "old");
  await wait(host, repeat.id);
  assert.deepEqual((await host.batchEvents({ after })).items.map(row => [row.kind, row.submissionId]),
    [["accepted", repeat.submissionId], ["settled", repeat.submissionId]]);
  assert.equal(await history(), "发a;查17;发b;发b;");
  await host.manage("unload", { name: "job" });
  await assert.rejects(host.submit("off", { run: { $job: "x" } }), { statusCode: 400 });
  assert.deepEqual(await host.query("new"), next);
});

test("共享调用尚有借用者时不能清理；显式重跑绕过根调用缓存", async t => {
  const { open } = await jobs(t);
  const host = await open();
  const echo = { run: { $echo: 3 } };
  await host.submit("owner", echo);
  const original = await wait(host, "owner");
  assert.partialDeepStrictEqual(original, { items: [{ result: 1 }] });
  await host.submit("borrower", echo);
  assert.partialDeepStrictEqual(await wait(host, "borrower"), { items: [{ result: 1, progress: 3 }] });
  const fresh = await host.control("owner", "rerun");
  const repeated = await wait(host, fresh.id);
  assert.deepEqual(repeated.items.map(i => "result" in i && i.result), [2], "显式重跑不应命中根调用缓存");
  const before = await host.batchEventTail();
  await assert.rejects(host.control("owner", "cleanup"), { statusCode: 409 });
  assert.deepEqual(await host.batchEventTail(), before, "清理被拒不能留下移除事件");
  await host.manage("cleanup", { id: "borrower" });
  const held = await host.submitHeld("borrower", echo);
  assert.equal(held.items[0].progress, undefined, "清理后同名新位置不能继承已确认的旧进度");
  await host.control("owner", "cleanup");
  await assert.rejects(host.query("owner"), { statusCode: 404 });
});

test("首位置退出并重启后，同键等待者按原额度接回；单项暂停期间其他工作能补位", async t => {
  const { file, put, open } = await hostFixture(t);
  const history = () => readFile(file("events"), "utf8");
  await writeFile(file("shared.mjs"), `
    import { appendFileSync } from "node:fs";
    export const key = x => x;
    export default x => { appendFileSync(new URL("events", import.meta.url), x + ";"); return x; };
  `);
  const request = { tasks: [{ id: "p", run: { $job: "共享" } }] };
  await put("host.json", { state: "shared.json", log: ".", init: {
    limits: { cpu: 1 }, plugins: { job: { module: "./shared.mjs", uses: { cpu: 1 } } },
  } });
  let host = await open();
  await host.manage("pause-limit", { name: "cpu" });
  await host.submit("A", request);
  // B 自己不能取得 CPU。只有接在 A 的同键调用上，才能在 A 退出后取得结果。
  await host.submit("B", { ...request, schedule: { limits: { cpu: 0 } } });
  await host.control("A", "pause");
  await host.control("B", "pause", "p");
  await host.control("A", "stop");
  await wait(host, "A", v => v.status === "cancelled");
  host = await open();
  await host.manage("resume-limit", { name: "cpu" });
  await host.submit("other", { run: { $job: "补位" } });
  await wait(host, "other");
  assert.equal(await history(), "补位;");
  await host.control("B", "resume", "p");
  assert.partialDeepStrictEqual(await wait(host, "B"), { items: [{ result: "共享" }] });
  assert.equal((await host.query("A")).status, "cancelled");
  assert.equal(await history(), "补位;共享;");
});

test("首位置退出后，原单沿用嵌套发起方的版本与触发授权，不借用等待者策略", async t => {
  const { file, open } = await hostFixture(t);
  const config = file("host.json");
  await writeFile(file("second.mjs"), "export default value => 'v2:' + value;");
  await writeFile(file("origin.mjs"), `
    import { once } from "node:events";
    export const key = input => input.id;
    export default async ({id}, ctx) => {
      await ctx.save(17);
      process.emit("jr-owner-saved", id);
      if (!ctx.signal.aborted) await once(ctx.signal, "abort");
      ctx.signal.throwIfAborted();
    };
    export async function resume(ticket, ctx) {
      try { return await ctx.call(ctx.input.via, { leaf: { $main: ticket } }); }
      catch (error) { if (/\\$main.*未绑定实例/.test(error.message)) return "未授权"; throw error; }
    }
    export const forward = (input, ctx) => ctx.call(input.leaf);
    export const original = (ticket, ctx) => ctx.setUsage({cpu: 1}).ok ? "v1:" + ticket : "借用了等待方上限";
  `);
  const forward = { module: "./origin.mjs#forward", slots: ["/leaf"] };
  await writeFile(config, JSON.stringify({
    state: "origin.json", log: ".", init: { limits: { cpu: 1 }, plugins: {
      owner: { module: "./origin.mjs", callbacks: { "/via": {} } }, forward,
      main: { module: "./origin.mjs#original", version: "1" },
    } }, catalog: { next: { module: "./second.mjs", version: "2" } },
  }));
  const run = (id: string) => ({ $owner: { id, via: { $forward: {} } } });
  let host = await open();
  const saved = () => once(process, "jr-owner-saved", { signal: AbortSignal.timeout(5000) });
  await Promise.all([
    saved(),
    host.submit("A", { run: { $forward: { leaf: run("version") } }, schedule: { limits: { cpu: 1 } } }),
  ]);
  await host.manage("subscribe", { name: "limited", objects: ["a"], actions: ["owner", "forward"],
    when: { event: "change" }, request: { run: run("grant") } });
  await Promise.all([saved(), host.report("event", { source: "change", object: "a", sequence: 1 })]);
  const info = await host.manage("inspect", {});
  assert("triggers" in info);
  const trigger = info.triggers.find(rule => rule.name === "limited")?.lastId;
  assert(trigger);
  await host.manage("register", { name: "main", alias: "next" });
  for (const [id, owner] of [["version", "A"], ["grant", trigger]]) {
    await host.submit(id, { run: run(id), schedule: { limits: { cpu: 0 } } });
    await wait(host, id, row => row.status === "running");
    await host.control(owner, "pause");
    await host.control(owner, "stop");
    await wait(host, owner, row => row.status === "cancelled");
  }
  host = await open();
  const results = await Promise.all(["version", "grant"].map(id => wait(host, id)));
  assert.deepEqual(results.map(({ items: [item] }) => "result" in item && item.result), ["v1:17", "未授权"]);
});

test("取消单项后立即关闭，重启沿用实际取消结果", async t => {
  const { open, history } = await jobs(t);
  let host = await open();
  await Promise.all([reported(), host.submit("stop", { run: { $job: "a" } })]);
  await host.control("stop", "stop");
  host = await open();
  assert.equal((await host.query("stop")).status, "cancelled");
  assert.equal(await history(), "发a;取消;");
});
