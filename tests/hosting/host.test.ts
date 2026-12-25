import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { openHost } from "../../plugins/just-run/service/host/host.ts";
import { object } from "../../packages/runtime/core/model.ts";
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
  const settings = {
    state: "./state.json", log: ".", // 故意使日志写入失败
    init: { plugins: { job: initial, echo: "./echo.mjs" }, limits: { cpu: 1 } },
    catalog: { next: { ...initial, module: "./second.mjs", version: "2" } },
  };
  const save = () => put("host.json", settings);
  const history = () => readFile(file("events"), "utf8");
  await put("first.mjs", first);
  await put("second.mjs", "export default value => 'v2:' + value;");
  await put("echo.mjs", `
    let runs = 0;
    export const key = x => x;
    export default (x, ctx) => { ctx.report(x); return ++runs; };
  `);
  await save();
  await put("events", "");
  return { file, settings, save, config, history, open, close };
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
  await assert.rejects(host.submit("bad", { tasks: [
    { id: "a", run: { $job: "a" } }, { id: "b", run: { $absent: "b" } },
  ] }), { statusCode: 400 });
  assert.equal((await host.list(0, 1)).total, 0);
  await close();
  assert.equal(await history(), "");
});

test("调额预演和同值设置不通知；观察者失败不影响并发同号接管和去重", async t => {
  const { open, history } = await jobs(t);
  const host = await open();
  const events: string[] = [];
  host.subscribe(({ kind }) => { events.push(kind); throw new Error("模拟观察者失败"); });
  const preview = await host.manage("set-limit", { name: "cpu", value: 0, dryRun: true });
  assert.partialDeepStrictEqual(preview, { proposed: { cpu: 0 }, limits: { cpu: 1 } });
  await host.manage("set-limit", { name: "cpu", value: 1 });
  assert.equal(events.length, 0);
  const request = { run: { $job: "same" } };
  const [a, b] = await Promise.all([host.submit("old", request), host.submit("old", request)]);
  assert.equal(a.id, "old");
  assert.equal(b.id, "old");
  assert.equal(a.submissionId, b.submissionId);
  await assert.rejects(host.submit("old", { run: { $job: "x" } }), { statusCode: 409 });
  await wait(host, "old");
  assert(events.includes("submit"));
  assert.equal(await history(), "发same;");
});

const request = { tasks: ["a", "b", "c"].map(id => ({ id, run: { $job: id } })) };

test("周期进度合并且不泄露私有进度；同轮暂停在整批恢复和重启后仍生效", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { open } = await jobs(t);
  let host = await open();
  const events: string[] = [];
  host.subscribe(({ kind }) => events.push(kind));
  await Promise.all([reported(), host.submit("old", request)]);
  const view = await host.query("old");
  assert.deepEqual(view.items.map(i => i.status), ["running", "queued", "queued"]);
  assert.equal(view.items[0].progress, undefined, "普通进度等待周期提交");
  assert(!JSON.stringify(view).includes("upstream"));
  // 同一轮触发周期保存和强制暂停。更新不得被较旧的进度快照覆盖。
  t.mock.timers.tick(1000);
  const paused = await host.control("old", "pause", "b");
  assert.equal(paused.items[0].progress, 2);
  assert(!JSON.stringify(paused).includes("upstream"), "公开进度入库后也不得夹带接续凭据");
  assert.equal(paused.items[1].status, "paused");
  assert.equal(events.filter(e => e === "progress").length, 1);
  await host.control("old", "pause");
  const resumed = await host.control("old", "resume");
  assert.equal(resumed.items[1].status, "paused", "整批恢复应保留单独暂停的项");
  host = await open();
  assert.equal((await host.query("old")).items[1].status, "paused");
});

async function snapshot(file: string) {
  const state: unknown = JSON.parse(await readFile(file, "utf8"));
  assert(object(state) && object(state.data) && Array.isArray(state.data.batches));
  const batch: unknown = state.data.batches[0];
  assert(object(batch) && Array.isArray(batch.items) && object(batch.items[0]));
  return { state, data: state.data, batch, item: batch.items[0] };
}

for (const fault of ["缺少原调用", "虚假成功"]) {
  test("快照摘要有效但" + fault + "时拒绝恢复，保留原件且不重新派发", async t => {
    const { open, close, file, settings, history } = await jobs(t);
    const host = await open();
    await Promise.all([reported(), host.submit("old", { run: { $job: "a" } })]);
    await close();
    const path = file(settings.state);
    const { state, data, item } = await snapshot(path);
    if (fault === "缺少原调用") data.calls = [];
    else item.outcome = { status: "done", result: "虚假成功" };
    state.checksum = hash("sha256", JSON.stringify(data));
    const content = JSON.stringify(state);
    await writeFile(path, content);
    await assert.rejects(open(), fault === "缺少原调用" ? /票据.*缺少.*原调用/ : /完成回执.*原调用/);
    assert.equal(await readFile(path, "utf8"), content);
    assert.equal(await history(), "发a;");
  });
}

test("旧快照重启按原版本续查、排队和重跑；新单改用新绑定，卸载不丢结果", async t => {
  const { file, open, close, history, settings, save } = await jobs(t);
  let host = await open();
  await Promise.all([reported(), host.submit("old", request)]);
  await host.control("old", "pause", "b");
  await host.control("old", "stop", "c");
  await wait(host, "old", v => v.items[2].status === "cancelled");
  await assert.rejects(host.manage("register", { name: "job", alias: "next", module: "./first.mjs" }), { statusCode: 400 });
  await host.manage("register", { name: "job", alias: "next" });
  await host.manage("pause-limit", { name: "cpu" });
  await close();
  assert.equal(await history(), "发a;");
  // 旧版逐批内联，目录已换到 2；按原单接续和排队的两项仍须使用 1。
  const path = file(settings.state);
  const { state, batch, data } = await snapshot(path);
  batch.versions = { job: "1", echo: "local" };
  delete data.revisions;
  state.checksum = hash("sha256", JSON.stringify(data));
  await writeFile(path, JSON.stringify(state));
  settings.init.limits.cpu = 4;
  await save();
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
  const old = await wait(host, "old", v => v.status === "cancelled");
  assert.deepEqual(old.items.map(i => "result" in i && i.result), ["原单17", "v1:b", false]);
  assert.equal(await history(), "发a;查17;发b;");
  const repeat = await host.control("old", "rerun", "b");
  assert.notEqual(repeat.id, "old");
  await wait(host, repeat.id);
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
  await assert.rejects(host.control("owner", "cleanup"), { statusCode: 409 });
  await host.manage("cleanup", { id: "borrower" });
  const held = await host.submitHeld("borrower", echo);
  assert.equal(held.items[0].progress, undefined, "清理后同名新位置不能继承已确认的旧进度");
  await host.control("owner", "cleanup");
  await assert.rejects(host.query("owner"), { statusCode: 404 });
});

for (const restart of [false, true]) {
  const name = restart ? "重启" : "在线";
  test(name + "：原批暂停后退出，另一批按原额度接回，共享项只开始一次", async t => {
    const { file, put, open } = await hostFixture(t);
    const history = () => readFile(file("events"), "utf8");
    await writeFile(file("shared.mjs"), `
      import { appendFileSync } from "node:fs";
      export const key = x => x;
      export default x => { appendFileSync(new URL("events", import.meta.url), x + ";"); return x; };
    `);
    const request = { tasks: [{ id: "p", run: { $job: name } }] };
    await put("host.json", { state: "shared.json", log: ".", init: {
      limits: { cpu: 1 }, plugins: { job: { module: "./shared.mjs", uses: { cpu: 1 } } },
    } });
    let host = await open();
    await host.manage("pause-limit", { name: "cpu" });
    await host.submit("A", request);
    // B 自己不能取得 CPU。只有接在 A 的同键调用上，才能在 A 退出后取得结果。
    await host.submit("B", { ...request, schedule: { limits: { cpu: 0 } } });
    await host.control("A", "pause");
    if (restart) await host.control("B", "pause", "p");
    await host.control("A", "stop");
    await wait(host, "A", v => v.status === "cancelled");
    if (restart) {
      host = await open();
    } else {
      await host.manage("unload", { name: "job" });
    }
    await host.manage("resume-limit", { name: "cpu" });
    if (restart) {
      await host.submit("other", { run: { $job: "补位" } });
      await wait(host, "other");
      assert(!(await history()).includes(name), "B 仍暂停时不能派发");
      await host.control("B", "resume", "p");
    }
    const result = await wait(host, "B");
    assert.deepEqual(result.items.map(i => "result" in i && i.result), [name]);
    if (!restart) await assert.rejects(host.control("B", "rerun"), { statusCode: 409 });
    assert.equal((await host.query("A")).status, "cancelled");
    assert.equal((await history()).split(name + ";").length - 1, 1);
  });
}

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

test("原件被换时只挂起受影响项，不改投；原件归位后完成旧单", async t => {
  const { file, open, close, history } = await jobs(t);
  let host = await open();
  await host.manage("pause-limit", { name: "cpu" });
  await host.submit("held", { run: { $job: "z" } });
  await wait(host, "held", v => v.items[0].reasons.length > 0);
  await close();
  await writeFile(file("first.mjs"), "export default () => '错误版本'");
  host = await open();
  const held = await host.query("held");
  assert.equal(held.status, "unconfirmed");
  assert.match("error" in held.items[0] ? held.items[0].error : "", /job@1/);
  await host.submit("ok", { run: { $echo: 7 } });
  await wait(host, "ok");
  await close();
  await writeFile(file("first.mjs"), first);
  host = await open();
  await host.manage("resume-limit", { name: "cpu" });
  await wait(host, "held");
  assert.equal(await history(), "发z;");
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

test("主文件被目录替换后拒绝提交和查询；关闭释放锁，恢复后不出现幽灵提交", async t => {
  const { file, open, close, history, settings } = await jobs(t);
  let host = await open();
  await rename(file(settings.state), file("valid"));
  await mkdir(file(settings.state));
  await assert.rejects(host.submit("lost", { run: { $job: "lost" } }), { statusCode: 503 });
  await assert.rejects(host.query("lost"), { statusCode: 503 });
  await assert.rejects(close(), /保存失败/);
  await rename(file(settings.state), file("obstruction"));
  await rename(file("valid"), file(settings.state));
  host = await open();
  await assert.rejects(host.query("lost"), { statusCode: 404 });
  assert.equal(await history(), "");
});
