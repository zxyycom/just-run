// 在独立仓根目录运行 node workflows/host.ts。只使用本次创建的目录与合成插件。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { once } from "node:events";
import { mock } from "node:test";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";

const root = await mkdtemp(join(tmpdir(), "jr-host-"));
const file = (name: string) => join(root, name);
process.env.JR_HOME = file("home");
const config = file("host.json");
const initial = { module: "./first.mjs", version: "1", uses: { cpu: 1 }, slots: ["/from"] };
const settings = {
  listen: "127.0.0.1:7310", state: "./state.json", log: ".", // 故意使日志写入失败
  init: { plugins: { job: initial, echo: "./echo.mjs" }, limits: { cpu: 1 } },
  catalog: { next: { ...initial, module: "./second.mjs", version: "2" } },
};
const save = () => writeFile(config, JSON.stringify(settings));
const history = () => readFile(file("events"), "utf8");
const first = `
  import { appendFileSync } from "node:fs";
  import { once } from "node:events";
  const log = text => appendFileSync(new URL("events", import.meta.url), text + ";");
  export default async (input, ctx) => {
    log("发" + input);
    if (input === "a") {
      await ctx.save({ upstream: "17" });
      for (let i=1; i<=1000; i++) ctx.report(i);
      process.emit("jr-fixture-reported");
      await once(ctx.signal, "abort");
      ctx.signal.throwIfAborted();
    }
    return "v1:" + input;
  };
  export function resume({ upstream }) { log("查" + upstream); return "原单" + upstream; }
  export function cancel() { log("取消"); }
`;
type Host = Awaited<ReturnType<typeof openHost>>;
type View = Awaited<ReturnType<Host["query"]>>;
async function wait(host: Host, id: string, ready: (view: View) => boolean = v => v.status === "done") {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (ready(view)) return view;
    if (Date.now() > end) assert.fail("等待超时：" + JSON.stringify(view));
    await delay(10);
  }
}

async function recovery() {
  let host = await openHost(config);
  try {
    await assert.rejects(openHost(config), /独占/);
    assert.deepEqual(await host.slots(), { job: ["/from"], echo: [] });
    await assert.rejects(host.submit("bad", { tasks: [
      { id: "a", run: { $job: "a" } }, { id: "b", run: { $absent: "b" } },
    ] }), { statusCode: 400 });
    assert.equal((await host.list(0, 1)).total, 0);
    const events: string[] = [];
    host.subscribe(({ kind }) => { events.push(kind); throw new Error("模拟观察者失败"); });
    const preview = await host.manage("set-limit", { name: "cpu", value: 0, dryRun: true });
    assert.partialDeepStrictEqual(preview, { proposed: { cpu: 0 }, limits: { cpu: 1 } });
    await host.manage("set-limit", { name: "cpu", value: 1 });
    assert.deepEqual(events, []);
    const request = { tasks: ["a", "b", "c"].map(id => ({ id, run: { $job: id } })) };
    const reported = once(process, "jr-fixture-reported", { signal: AbortSignal.timeout(5000) });
    const receipts = await Promise.all([host.submit("old", request), host.submit("old", request)]);
    assert.deepEqual(receipts.map(r => r.id), ["old", "old"]);
    await assert.rejects(host.submit("old", { run: { $job: "x" } }), { statusCode: 409 });
    await reported;
    const view = await host.query("old");
    assert.deepEqual(view.items.map(i => i.status), ["running", "queued", "queued"]);
    assert.equal(view.items[0].progress, undefined, "普通进度等待周期提交");
    assert(!JSON.stringify(view).includes("upstream"));
    // 同一轮触发周期保存和强制暂停。更新不得被较旧的进度快照覆盖。
    mock.timers.tick(1000);
    const paused = await host.control("old", "pause", "b");
    assert.equal(paused.items[0].progress, 1000);
    assert.equal(paused.items[1].status, "paused");
    assert.equal(events.filter(e => e === "progress").length, 1);
    await host.control("old", "pause");
    const resumed = await host.control("old", "resume");
    assert.equal(resumed.items[1].status, "paused", "整批恢复应保留单独暂停的项");
    await host.control("old", "stop", "c");
    await wait(host, "old", v => v.items[2].status === "cancelled");
    await assert.rejects(host.manage("register", { name: "job", alias: "next", module: "./first.mjs" }), { statusCode: 400 });
    await host.manage("register", { name: "job", alias: "next" });
    await host.manage("pause-limit", { name: "cpu" });
    await host.close();
    assert.equal(await history(), "发a;");
    // 旧版逐批内联，目录已换到 2；按原单接续和排队的两项仍须使用 1。
    const legacy = JSON.parse(await readFile(file(settings.state), "utf8"));
    // 摘要可读但事实矛盾：不得重新派发原单，也不得把尚未完成的调用交付为成功。
    for (const fault of ["missing", "conflict"]) {
      const damaged = structuredClone(legacy);
      if (fault === "missing") damaged.data.calls = [];
      else damaged.data.batches[0].items[0].outcome = { status: "done", result: "虚假成功" };
      damaged.checksum = hash("sha256", JSON.stringify(damaged.data));
      const content = JSON.stringify(damaged);
      await writeFile(file(settings.state), content);
      await assert.rejects(openHost(config), fault === "missing" ? /票据缺少对应/ : /完成回执与原调用/);
      assert.equal(await readFile(file(settings.state), "utf8"), content, "启动失败应保留原快照");
    }
    assert.equal(await history(), "发a;");
    legacy.data.batches[0].versions = { job: "1", echo: "local" };
    delete legacy.data.revisions;
    legacy.checksum = hash("sha256", JSON.stringify(legacy.data));
    await writeFile(file(settings.state), JSON.stringify(legacy));
    settings.init.limits.cpu = 4;
    await save();
    host = await openHost(config);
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
    console.log("原批、进度、切版、停机续查、重跑", await history());
    const echo = { run: { $echo: 3 } };
    await host.submit("owner", echo);
    await wait(host, "owner");
    await host.submit("borrower", echo);
    await wait(host, "borrower");
    const fresh = await host.control("owner", "rerun");
    const repeated = await wait(host, fresh.id);
    assert.deepEqual(repeated.items.map(i => "result" in i && i.result), [2], "显式重跑不应命中根调用缓存");
    await assert.rejects(host.control("owner", "cleanup"), { statusCode: 409 });
    await host.manage("cleanup", { id: "borrower" });
    await host.control("owner", "cleanup");
    await assert.rejects(host.query("owner"), { statusCode: 404 });
    await host.manage("unload", { name: "job" });
    await assert.rejects(host.submit("off", { run: { $job: "x" } }), { statusCode: 400 });
    assert.deepEqual(await host.query("new"), next);
    console.log("引用保护、清理与卸载通过");
  } finally {
    await host.close();
  }
}

async function shared(restart: boolean) {
  const state = restart ? "shared-restart.json" : "shared.json";
  const name = restart ? "重启" : "在线";
  const request = { tasks: [{ id: "p", run: { $job: name } }] };
  await writeFile(config, JSON.stringify({ state, log: ".", init: {
    limits: { cpu: 1 }, plugins: { job: { module: "./shared.mjs", uses: { cpu: 1 } } },
  } }));
  let host = await openHost(config);
  try {
    await host.manage("pause-limit", { name: "cpu" });
    await host.submit("A", request);
    // B 自己不能取得 CPU。只有接在 A 的同键调用上，才能在 A 退出后取得结果。
    await host.submit("B", { ...request, schedule: { limits: { cpu: 0 } } });
    await host.control("A", "pause");
    if (restart) await host.control("B", "pause", "p");
    await host.control("A", "stop");
    await wait(host, "A", v => v.status === "cancelled");
    if (restart) {
      await host.close();
      host = await openHost(config);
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
    console.log(name + "：原批暂停后退出，共享项只开始一次，B 取得结果");
  } finally {
    await host.close();
  }
}

// 首位置退出后，接回的是它保存的单号，不能用剩余等待者的回调授权或新版本。
async function sharedOrigin() {
  await writeFile(file("origin.mjs"), `
    import { once } from "node:events";
    export const key = input => input.id;
    export default async ({id}, ctx) => {
      await ctx.save(17);
      process.emit("jr-owner-saved", id);
      await once(ctx.signal, "abort");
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
  let host = await openHost(config);
  try {
    const saved = () => once(process, "jr-owner-saved", { signal: AbortSignal.timeout(5000) });
    const nested = saved();
    await host.submit("A", { run: { $forward: { leaf: run("version") } }, schedule: { limits: { cpu: 1 } } });
    await nested;
    await host.manage("subscribe", { name: "limited", objects: ["a"], actions: ["owner", "forward"],
      when: { event: "change" }, request: { run: run("grant") } });
    const restricted = saved();
    await host.report("event", { source: "change", object: "a", sequence: 1 });
    await restricted;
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
    await host.close();
    host = await openHost(config);
    const results = await Promise.all(["version", "grant"].map(id => wait(host, id)));
    assert.deepEqual(results.map(({ items: [item] }) => "result" in item && item.result), ["v1:17", "未授权"]);
    console.log("共享原单按嵌套首位置的旧版和触发授权接续");
  } finally {
    await host.close();
  }
}

async function failures() {
  settings.state = "isolated.json";
  settings.init.limits.cpu = 1;
  await save();
  let host = await openHost(config);
  try {
    await host.manage("pause-limit", { name: "cpu" });
    await host.submit("held", { run: { $job: "z" } });
    await wait(host, "held", v => v.items[0].reasons.length > 0);
    await host.close();
    await writeFile(file("first.mjs"), "export default () => '错误版本'");
    host = await openHost(config);
    const held = await host.query("held");
    assert.equal(held.status, "unconfirmed");
    assert.match("error" in held.items[0] ? held.items[0].error : "", /job@1/);
    await host.submit("ok", { run: { $echo: 7 } });
    await wait(host, "ok");
    await host.close();
    await writeFile(file("first.mjs"), first);
    host = await openHost(config);
    await host.manage("resume-limit", { name: "cpu" });
    await wait(host, "held");
    assert((await history()).endsWith("发z;"));
    console.log("改版拒绝改投、其余项可用，原模块归位后恢复");
    await host.submit("stop", { run: { $job: "a" } });
    await wait(host, "stop", v => v.items[0].progress === 1000);
    await host.control("stop", "stop");
    await host.close();
    host = await openHost(config);
    assert.equal((await host.query("stop")).status, "cancelled");
    assert((await history()).endsWith("发a;取消;"));
    console.log("单项取消后立即关闭，恢复沿用实际取消结果");
    await rename(file(settings.state), file("valid"));
    await mkdir(file(settings.state));
    await assert.rejects(host.submit("lost", { run: { $job: "lost" } }), { statusCode: 503 });
    await assert.rejects(host.query("lost"), { statusCode: 503 });
    await assert.rejects(host.close(), /保存失败/);
    await rename(file(settings.state), file("obstruction"));
    await rename(file("valid"), file(settings.state));
    host = await openHost(config);
    await assert.rejects(host.query("lost"), { statusCode: 404 });
    assert(!(await history()).includes("lost"));
    console.log("快照失败不派发、不回执、关闭释放锁");
  } finally {
    await host.close();
  }
}

try {
  await writeFile(file("first.mjs"), first);
  await writeFile(file("second.mjs"), "export default value => 'v2:' + value;");
  await writeFile(file("echo.mjs"), "let runs = 0; export const key = x => x; export default () => ++runs;");
  await save();
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    await recovery();
  } finally {
    mock.timers.reset();
  }
  await failures();
  await writeFile(file("shared.mjs"), `
    import { appendFileSync } from "node:fs";
    export const key = x => x;
    export default x => { appendFileSync(new URL("events", import.meta.url), x + ";"); return x; };
  `);
  await shared(false);
  await shared(true);
  await sharedOrigin();
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
