// node workflows/host-triggers.ts。只用临时项目、合成业务调用与可控的绝对毫秒时钟。
import assert from "node:assert/strict";
import { once, type EventEmitter } from "node:events";
import { mkdir, mkdtempDisposable, readFile, rename, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createHostTriggers, type TriggerHost } from "../src/host-triggers.ts";
import { openHost } from "../src/host.ts";
import { triggerRule } from "../src/trigger-rules.ts";

type Host = Awaited<ReturnType<typeof openHost>>;
const minute = 60_000;
const grant = (rule: string, actions = ["sample"], source?: string) => ({ project: "./jr.yaml", rule, actions, source });
const admin = (host: Host, action: string, name: string) => host.manage(action + "-trigger", { name });

async function fixture(t: TestContext, yaml: string) {
  const root = await mkdtempDisposable(join(tmpdir(), "jr-triggers-"));
  const file = (name: string) => join(root.path, name);
  let host: Host | undefined;
  t.after(async () => {
    try { await host?.close(); } finally { await root.remove(); }
  });
  process.env.JR_HOME = file("home");
  await mkdir(file("home"));
  let now = 0;
  const armed = new Map<() => void, number>();
  const clock = {
    now: () => now,
    schedule(at: number, wake: () => void) {
      armed.set(wake, at);
      return () => armed.delete(wake);
    },
  };
  await writeFile(file("jr.yaml"), "exports:\n  triggers:\n" + yaml);
  await writeFile(file("calls"), "");
  await writeFile(file("actions.mjs"), `
    import { appendFileSync } from "node:fs";
    import { once } from "node:events";
    function sent(item) {
      appendFileSync(new URL("calls", import.meta.url), JSON.stringify(item) + "\\n");
    }
    export const key = input => input;
    export default input => { sent(input); return input; };
    export function policy(input) {
      sent(input);
      return {nextAt: input.object === "A" && input.round === 1 ? 180000 : null};
    }
    export async function worker(input, ctx) {
      sent(input);
      if (input === "manual" || (input.object === "A" && input.round === 1)) {
        process.emit("jr-trigger-started");
        await once(ctx.signal, "abort");
        ctx.signal.throwIfAborted();
      }
      return input;
    }
    export function pulse(_, ctx) {
      return [ctx.setUsage({budget:90}).ok, ctx.setUsage({}).ok];
    }
    export function warn(value, ctx) {
      sent(value);
      return ctx.setUsage({budget:1}).ok;
    }
    export async function uncertain(input, ctx) {
      sent(input);
      await ctx.save({order:"pending"});
      throw new Error("外部受理不明");
    }
  `);
  const init = {
    limits: { cpu: 1, budget: 100 },
    plugins: {
      sample: { module: "./actions.mjs", slots: ["/from"] }, policy: "./actions.mjs#policy",
      pulse: "./actions.mjs#pulse", warn: "./actions.mjs#warn", uncertain: "./actions.mjs#uncertain",
      worker: { module: "./actions.mjs#worker", uses: { cpu: 1 } },
    },
  };
  async function open(triggers?: Record<string, ReturnType<typeof grant>>, catalog?: object) {
    if (triggers) await writeFile(file("config.json"), JSON.stringify({ state: "state.json", log: "events.log", init, triggers, catalog }));
    host = await openHost(file("config.json"), clock);
    return host;
  }
  return {
    file, open,
    calls: async () => (await readFile(file("calls"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as unknown),
    tick(to: number) {
      now = to;
      for (const [wake, at] of armed) if (at <= now) {
        armed.delete(wake);
        wake();
      }
    },
    deadlines: () => [...armed.values()],
  };
}

type Row = Awaited<ReturnType<Host["query"]>>;
async function wait(host: Host, count: number, ready = (items: Row[]) => items.every(row => row.status === "done")) {
  const end = Date.now() + 5000;
  for (;;) {
    const { items, total } = await host.list(0, 100);
    assert(total <= count, "出现额外批次：" + JSON.stringify(items));
    if (total === count && items.length === count && ready(items)) return items;
    if (Date.now() >= end) assert.fail("等待 " + count + " 个回执超时：" + JSON.stringify(items));
    await delay(5);
  }
}

test("白名单限制根和嵌套动作、来源与对象；手动请求不解释规则变量", async t => {
  const f = await fixture(t, `
    nested:
      objects: [A]
      when: {event: changed}
      request: {run: {$sample: {from: {$worker: x}}}}
    exhausted:
      objects: [A]
      when: {available: cpu, below: 1, reset: 1}
      request: {run: {$worker: x}}
    hidden:
      objects: [A]
      when: {at: 0}
      request: {run: {$sample: hidden}}
  `);
  await assert.rejects(f.open({ x: grant("nested", ["worker"], "changed") }), /未绑定实例/);
  await assert.rejects(f.open({ x: grant("nested", ["sample"], "changed") }), /未绑定实例/);
  await assert.rejects(f.open({ x: grant("nested", ["sample", "worker"], "other") }), /来源未授权/);
  await assert.rejects(f.open({ x: grant("exhausted", ["worker"], "cpu") }), /不能占用被监测额度/);
  const host = await f.open({ x: grant("nested", ["sample", "worker"], "changed") });
  await assert.rejects(host.manage("event", { source: "changed", object: "B", sequence: 1 }), { statusCode: 404 });
  await assert.rejects(admin(host, "enable", "hidden"), { statusCode: 404 });
  await host.submit("manual", { run: { $sample: "$trigger.round" } });
  await wait(host, 1);
  assert.deepEqual(await f.calls(), ["$trigger.round"]);
});

test("单次、迟醒、恢复原节奏、重启保留暂停；同轮共享一次采集，下一轮重新取值", async t => {
  const f = await fixture(t, `
    once: {objects: [A], when: {at: 300000}, request: {run: {$sample: once}}}
    refresh:
      objects: [A]
      when: {at: 300000, every: 300000}
      request:
        tasks:
          - {id: first, run: {$sample: $trigger.round}}
          - {id: second, run: {$sample: $trigger.round}}
  `);
  let host = await f.open({ once: grant("once"), poll: grant("refresh") });
  f.tick(5 * minute);
  await wait(host, 2);
  f.tick(5 * minute);
  f.tick(16 * minute);
  await wait(host, 3);
  f.tick(20 * minute);
  await wait(host, 4);
  await admin(host, "pause", "poll");
  await host.close();
  f.tick(36 * minute);
  host = await f.open();
  assert.equal((await host.list(0, 10)).total, 4);
  await admin(host, "resume", "poll");
  const rows = await wait(host, 5);
  assert.equal(rows.find(row => row.trigger?.name === "once")?.trigger?.at, 5 * minute);
  for (const [index, at] of [5, 15, 20, 35].entries()) {
    const poll = rows.find(row => row.trigger?.name === "poll" && row.trigger.at === at * minute);
    assert(poll);
    assert.equal(poll.items.length, 2);
    assert.partialDeepStrictEqual(poll.items, [
      { id: "first", status: "done", result: index + 1 }, { id: "second", status: "done", result: index + 1 },
    ]);
  }
  assert.deepEqual((await f.calls()).sort(), [1, 2, 3, 4, "once"]);
  await admin(host, "disable", "poll");
  assert.deepEqual(f.deadlines(), []);
  await admin(host, "enable", "poll");
  assert.deepEqual(f.deadlines(), [40 * minute]);
  await host.close();
  assert.deepEqual(f.deadlines(), []);
  f.tick(50 * minute);
  assert.equal((await f.calls()).length, 5);
});

test("同一策略让 A 提前、B 停检；旧唤醒不重发", async t => {
  const f = await fixture(t, `
    check:
      objects: [A, B]
      when: {at: 0, every: 600000, policy: true}
      request: {run: {$policy: {object: $trigger.object, round: $trigger.round}}}
  `);
  let host = await f.open({ policy: grant("check", ["policy"]) });
  await wait(host, 2);
  assert.deepEqual(new Set(await f.calls()), new Set([{ object: "A", round: 1 }, { object: "B", round: 1 }]));
  assert.deepEqual(f.deadlines(), [3 * minute]);
  f.tick(3 * minute);
  const rows = await wait(host, 3);
  assert.partialDeepStrictEqual(rows.find(row => row.trigger?.round === 2)?.trigger, { object: "A", at: 3 * minute });
  assert.deepEqual(f.deadlines(), []);
  await host.close();
  f.tick(10 * minute);
  // 旧定时器已撤销，单纯推进空时钟不能证明旧计划失效；重启会实际复核到期轮次。
  host = await f.open();
  assert.deepEqual(f.deadlines(), []);
  assert.equal((await host.list(0, 10)).total, 3);
  assert.deepEqual((await f.calls()).slice(2), [{ object: "A", round: 2 }]);
});

test("账本 40、19、18、21、30、19 与 A/B 静默窗口跨重启；预演和旧序号不改变轨迹", async t => {
  const f = await fixture(t, `
    low:
      objects: [A]
      when: {source: ledger, below: 20, reset: 30}
      request: {run: {$sample: {balance: $trigger.value, round: $trigger.round}}}
    edit:
      objects: [A, B]
      when: {event: changed, debounce: 10000}
      request: {run: {$sample: $trigger.object}}
  `);
  let host = await f.open({ balance: grant("low", ["sample"], "ledger"), edits: grant("edit", ["sample"], "changed") });
  const observe = (sequence: number, value: number, dryRun = false) =>
    host.manage("observe", { source: "ledger", object: "A", sequence, value, dryRun });
  const event = (object: string, sequence: number) => host.manage("event", { source: "changed", object, sequence });
  await event("A", 0);
  await observe(0, 40);
  await observe(1, 10, true);
  await observe(1, 19);
  await wait(host, 1);
  f.tick(2000);
  await event("B", 0);
  f.tick(4000);
  await event("A", 1);
  await host.close();
  host = await f.open();
  await observe(1, 100);
  await observe(2, 18);
  await observe(3, 21);
  await observe(4, 30);
  await observe(5, 19);
  await wait(host, 2);
  f.tick(8000);
  await event("A", 1);
  assert.deepEqual(f.deadlines(), [12000]);
  f.tick(12000);
  await wait(host, 3);
  assert.deepEqual(f.deadlines(), [14000]);
  f.tick(14000);
  const rows = await wait(host, 4);
  assert.deepEqual(rows.filter(r => r.trigger?.name === "edits").map(r => r.trigger?.at).sort(), [12000, 14000]);
  assert.deepEqual(await f.calls(), [{ balance: 19, round: 1 }, { balance: 19, round: 2 }, "B", "A"]);
});

test("额度同步 100 → 10 → 100 不漏报；预演、同值不提醒，耗尽仍能提醒", async t => {
  const f = await fixture(t, `
    low:
      objects: [pool]
      when: {available: budget, below: 20, reset: 30}
      request: {run: {$warn: $trigger.value}}
  `);
  const host = await f.open({ low: grant("low", ["warn"], "budget") });
  await assert.rejects(host.manage("observe", { source: "budget", object: "pool", sequence: 99, value: 9 }), { statusCode: 404 });
  await host.manage("set-limit", { name: "budget", value: 5, dryRun: true });
  await host.submit("pulse", { run: { $pulse: {} } });
  const rows = await wait(host, 2);
  assert.partialDeepStrictEqual(rows.find(row => row.trigger?.name === "low"), { items: [{ result: false }] },
    "提醒不能动态占用刚刚归还的额度");
  assert.partialDeepStrictEqual(await host.query("pulse"), { items: [{ result: [true, true] }] });
  await host.manage("set-limit", { name: "budget", value: 0 });
  await host.manage("set-limit", { name: "budget", value: 0 });
  await wait(host, 3);
  assert.deepEqual(await f.calls(), [10, 0]);
  await admin(host, "disable", "low");
  await host.manage("set-limit", { name: "budget", value: 7 }); // 无订阅时改变余额，不能沿用上次的 0。
  await host.manage("subscribe", { name: "late", objects: ["pool"], actions: ["warn"],
    when: { available: "budget", below: 20, reset: 30 }, request: { run: { $warn: "$trigger.value" } } });
  const late = await wait(host, 4);
  assert(late.some(row => row.trigger?.name === "late"), "未发生新占用也须校准后来订阅的余额");
  assert.deepEqual(await f.calls(), [10, 0, 7]);
});

test("手动与巡检竞争同一额度；A 执行中、B 批次暂停，各自只补最新待办", async t => {
  const f = await fixture(t, `
    work:
      objects: [A, B]
      when: {at: 5000, every: 5000}
      request: {run: {$worker: {object: $trigger.object, round: $trigger.round}}}
  `);
  let host = await f.open({ poll: grant("work", ["worker"]) });
  const started = () => once(process, "jr-trigger-started", { signal: AbortSignal.timeout(5000) });
  const manual = started();
  await host.submit("manual", { run: { $worker: "manual" } });
  await manual;
  f.tick(5000);
  const blocked = await wait(host, 3, rows => rows.every(row => row.id === "manual" || row.items[0].reasons.length));
  const cpu = { name: "cpu", scope: "shared", used: 1, limit: 1, amount: 1 };
  assert.deepEqual(blocked.map(row => [row.trigger?.object ?? row.id, row.items[0].reasons]),
    [["manual", []], ["A", [cpu]], ["B", [cpu]]], "同刻按声明顺序登记，同名任务项的等待原因不能串批");
  const [, a, b] = blocked;
  assert.deepEqual(await host.list(1, 1), { offset: 1, limit: 1, total: 3, items: [await host.query(a.id)] });
  assert.deepEqual((await host.list(3, 1)).items, []);
  assert.deepEqual(await f.calls(), ["manual"]);
  await host.control(b.id, "pause");
  const running = started();
  await host.control("manual", "stop");
  await running;
  f.tick(10000);
  const info = await host.manage("inspect", {});
  assert("triggers" in info);
  assert.deepEqual(info.triggers.map(row => row.pending), [10000, 10000], "先确认两份待办均已产生，再推进下一轮");
  f.tick(15000);
  assert.equal((await host.list(0, 10)).total, 3);
  await host.control(a.id, "stop");
  await wait(host, 4, rows => rows.some(row => row.trigger?.object === "A" && row.trigger.round === 3 && row.status === "done"));
  await host.close();
  host = await f.open();
  assert.equal((await host.query(b.id)).status, "paused");
  await host.control(b.id, "resume");
  const rows = await wait(host, 5, rows => rows.every(row =>
    row.id === "manual" || row.id === a.id ? row.status === "cancelled" : row.status === "done"));
  assert.deepEqual(rows.filter(row => row.trigger?.round === 3).map(row => row.trigger?.at), [15000, 15000]);
  assert.deepEqual(await f.calls(), ["manual", { object: "A", round: 1 }, { object: "A", round: 3 },
    { object: "B", round: 1 }, { object: "B", round: 3 }]);
});

const event = { source: "changed", object: "A", sequence: 1 };
const change = { update: grant("changed", ["sample"], "changed") };
const immediate = `
    changed:
      objects: [A]
      when: {event: changed}
      request: {run: {$sample: $trigger.round}}
`;

test("缺件仅挂起受影响的轮次；切版不能代发，补回原件后保留每次越界的值", async t => {
  const f = await fixture(t, immediate + `
    due: {objects: [A], when: {at: 100}, request: {run: {$sample: once}}}
    low:
      objects: [A]
      when: {source: ledger, below: 20, reset: 30}
      request: {run: {$sample: $trigger.value}}
    other: {objects: [B], when: {at: 100}, request: {run: {$worker: ok}}}
  `);
  // 只移动 sample 的原件，其他动作使用独立模块。
  await writeFile(f.file("old.mjs"), await readFile(f.file("actions.mjs")));
  let host = await f.open({ ...change, due: grant("due"), low: grant("low", ["sample"], "ledger"),
    other: grant("other", ["worker"]) }, {
    original: { module: "./old.mjs", version: "1" }, next: { module: "./actions.mjs", version: "2" },
  });
  await host.manage("register", { name: "sample", alias: "original" });
  await host.close();
  await rename(f.file("old.mjs"), f.file("shelved"));
  f.tick(100);
  host = await f.open();
  await host.manage("event", event);
  for (const [sequence, value] of [19, 30, 17].entries()) {
    await host.manage("observe", { source: "ledger", object: "A", sequence, value });
  }
  assert.deepEqual(f.deadlines(), []);
  await wait(host, 1);
  await host.manage("register", { name: "sample", alias: "next" });
  await host.close();
  host = await f.open();
  assert.equal((await host.list(0, 10)).total, 1);
  assert.deepEqual(await f.calls(), ["ok"]);
  await host.close();
  await rename(f.file("shelved"), f.file("old.mjs"));
  host = await f.open();
  await host.manage("event", event);
  const rows = await wait(host, 5);
  assert.deepEqual(rows.filter(row => row.trigger?.name !== "other").map(row => row.items[0].version), ["1", "1", "1", "1"]);
  assert.deepEqual((await f.calls()).sort(), [1, 17, 19, "ok", "once"]);
});

test("候选占用受监测额度时拒绝注册，原绑定继续运行并可重启", async t => {
  const f = await fixture(t, `
    low: {objects: [A], when: {available: cpu, below: 1, reset: 1}, request: {run: {$sample: alert}}}
  `);
  let host = await f.open({ warn: grant("low", ["sample"], "cpu") },
    { bad: { module: "./actions.mjs", version: "bad", uses: { cpu: 1 } } });
  await assert.rejects(host.manage("register", { name: "sample", alias: "bad" }), { statusCode: 409 });
  await host.manage("set-limit", { name: "cpu", value: 0 });
  await wait(host, 1);
  await host.close();
  host = await f.open();
  const info = await host.manage("inspect", {});
  assert("plugins" in info);
  assert.deepEqual(info.plugins.filter(p => p.name === "sample"), [
    { name: "sample", version: "local", active: true, available: true },
  ]);
  assert.deepEqual(await f.calls(), ["alert"]);
});

test("等价路径切换不能重放清理过的单次和事件，也不能绕过暂停、停用", async t => {
  const f = await fixture(t, immediate + `
    once: {objects: [A], when: {at: 0}, request: {run: {$sample: once}}}
    later: {objects: [A], when: {at: 100}, request: {run: {$sample: later}}}
  `);
  const grants = { once: grant("once"), ...change, paused: grant("later"), off: grant("later") };
  let host = await f.open(grants);
  await host.manage("event", event);
  for (const row of await wait(host, 2)) await host.control(row.id, "cleanup");
  await admin(host, "pause", "paused");
  await admin(host, "disable", "off");
  await host.close();
  f.tick(100);
  host = await f.open(Object.fromEntries(Object.entries(grants).map(([name, spec]) => [name, { ...spec, project: "jr.yaml" }])));
  const info = await host.manage("inspect", {});
  assert("triggers" in info);
  assert.deepEqual(info.triggers.map(row => row.name), Object.keys(grants), "计时和即时规则恢复后仍按原声明次序显示");
  await host.manage("event", event);
  assert.equal((await host.list(0, 10)).total, 0);
  assert.deepEqual((await f.calls()).sort(), [1, "once"]);
});

test("移除再配置恢复原启用状态，不覆盖管理员暂停或停用", async t => {
  const f = await fixture(t, immediate);
  const grants = { ...change, paused: change.update, off: change.update };
  let host = await f.open(grants);
  await admin(host, "pause", "paused");
  await admin(host, "disable", "off");
  await host.close();
  await (await f.open({})).close();
  host = await f.open(grants);
  const info = await host.manage("event", event);
  assert("triggers" in info);
  assert.deepEqual(Object.fromEntries(info.triggers.map(r => [r.name, [r.enabled, r.paused]])), {
    update: [true, false], paused: [true, true], off: [false, true],
  });
  assert.equal((await wait(host, 1))[0].trigger?.name, "update");
  assert.deepEqual(await f.calls(), [1]);
});

test("新订阅从来源水位开始；取消再订不唤醒旧防抖窗口", async t => {
  const f = await fixture(t, immediate);
  let host = await f.open(change);
  await host.manage("event", event);
  await wait(host, 1);
  const spec = { name: "other", objects: ["A"], actions: ["sample"], when: { event: "changed", debounce: 10 },
    request: { run: { $sample: "debounced" } } };
  await host.manage("subscribe", spec);
  await host.close();
  await assert.rejects(f.open({ ...change, other: change.update }), /触发规则名称冲突：other/);
  // 给文件设置旧时间标记，避免两次写入落在同一文件系统时钟刻度内。
  const state = f.file("state.json");
  await utimes(state, 1, 1);
  const before = await stat(state);
  host = await f.open(change);
  assert.equal((await stat(state)).mtimeMs, before.mtimeMs, "订阅和水位未变，重启不应重写快照");
  await host.manage("event", event);
  assert.deepEqual(f.deadlines(), [], "重复序号对新订阅也无效");
  await host.manage("event", { ...event, sequence: 2 });
  assert.deepEqual(f.deadlines(), [10]);
  await host.manage("unsubscribe", { name: spec.name });
  f.tick(12);
  await host.manage("subscribe", spec);
  await wait(host, 2);
  await host.manage("event", { ...event, sequence: 3 });
  f.tick(22);
  const rows = await wait(host, 4);
  assert.deepEqual(rows.filter(row => row.trigger?.name === "other").map(row => row.trigger?.at), [22]);
});

test("退订待办按原规则逐项核权；兼容逐对象内联的旧快照，排空后释放规则", () => {
  const rule = triggerRule("poll", { objects: ["A", "B"], when: { at: 10, every: 10 },
    request: { run: { $sample: "$trigger.object" } } }, ["sample"], {}, "subscription");
  const rules = new Map([[rule.key, rule]]);
  const clock = { now: () => 10, schedule: () => () => {} };
  const host: TriggerHost = {
    wake() {}, settled() {}, versions: () => ({ sample: "old" }), stage: () => "missing",
  };
  const driver = createHostTriggers(rules, undefined, false, host, clock)!;
  driver.advance();
  const saved = driver.snapshot(new Map());
  driver.close();
  assert.equal(saved.retired?.length, 1, "两个对象共用一份退役规则");
  const legacy = { ...saved, retired: undefined, runs: saved.runs.map(run => ({ ...run, retired: rule })) };
  const invalid = structuredClone(saved);
  invalid.runs[1].waiting![0].versions = { sample: "old", extra: "unapproved" };
  assert.throws(() => createHostTriggers(new Map(), invalid, true, host, clock), /授权范围/);
  assert.throws(() => createHostTriggers(new Map(), { ...saved, retired: [] }, true, host, clock), /缺少退役规则/);
  const conflict = structuredClone(legacy);
  conflict.runs[1].retired = { ...rule, actions: ["sample", "extra"] };
  assert.throws(() => createHostTriggers(new Map(), conflict, true, host, clock), /退役规则.*不一致/);
  for (const snapshot of [legacy, saved]) {
    const restored = createHostTriggers(new Map(), JSON.parse(JSON.stringify(snapshot)), true, {
      ...host, stage: (_, { record, versions }) => ({ id: [record.object, record.occurrence, versions.sample].join(":") }),
    }, clock)!;
    assert.deepEqual(restored.advance([], true), ["A:1:old", "B:1:old"]);
    assert(!restored.snapshot().retired?.length, "排空后不再保留退役规则");
    restored.close();
  }
});

test("替换巡检规则只排空旧轮次已登记的待办", async t => {
  const f = await fixture(t, immediate);
  const host = await f.open({});
  await writeFile(f.file("scan.mjs"), `
    import { once } from "node:events";
    export default async function scan(round, ctx) {
      if (round === 1) { process.emit("jr-scan-start"); await once(process, "jr-scan-release", { signal: ctx.signal }); }
      return "old:" + round;
    }`);
  async function replace(at: number, every: number) {
    await writeFile(f.file("jr.yaml"), JSON.stringify({
      name: "poller", defaultService: "scan", exports: {
        actions: { scan: "./scan.mjs" }, services: { scan: { actions: ["scan"], triggers: ["poll"] } },
        triggers: { poll: { objects: ["A"], when: { at, every }, request: { run: { $scan: "$trigger.round" } } } },
      },
    }));
    const project = f.file("jr.yaml");
    const plan = await host.manage("preview-attach", { project });
    assert("preview" in plan && plan.preview && typeof plan.preview === "object" && "revision" in plan.preview);
    assert.equal(typeof plan.preview.revision, "string");
    await host.manage("attach", { project, revision: String(plan.preview.revision) });
  }
  await replace(100, 10);
  const started = once(process, "jr-scan-start", { signal: AbortSignal.timeout(5000) });
  f.tick(100);
  await started;
  f.tick(110);
  const state = await host.manage("inspect", {});
  assert("triggers" in state && state.triggers[0].pending === 110);
  await writeFile(f.file("scan.mjs"), 'export default round => "new:" + round;');
  await replace(200, 100);
  const signals: EventEmitter = process;
  signals.emit("jr-scan-release");
  await wait(host, 2);
  f.tick(200);
  const rows = await wait(host, 3);
  assert.deepEqual(rows.map(row => row.items.map(item => "result" in item && item.result)),
    [["old:1"], ["old:2"], ["new:1"]]);
});

test("旧状态须启用；保存失败不外发，恢复最后有效快照仍可接收同一事件", async t => {
  const f = await fixture(t, immediate);
  await (await f.open({})).close();
  let host = await f.open(change);
  await assert.rejects(host.manage("event", event), { statusCode: 404 });
  await admin(host, "enable", "update");
  const state = f.file("state.json");
  await rename(state, f.file("valid"));
  await mkdir(state);
  await assert.rejects(host.manage("event", event), { statusCode: 503 });
  await assert.rejects(host.close(), /保存失败/);
  assert.deepEqual(await f.calls(), []);
  await rename(state, f.file("obstruction"));
  await rename(f.file("valid"), state);
  host = await f.open();
  assert.equal((await host.list(0, 10)).total, 0);
  await host.manage("event", event);
  await wait(host, 1);
  assert.deepEqual(await f.calls(), [1]);
});

test("保存后派发前关闭；原号只接续一次，新订阅不补旧单，清理不清水位", { timeout: 10000 }, async t => {
  const f = await fixture(t, immediate);
  let host = await f.open(change);
  const closed = Promise.withResolvers<void>();
  host.subscribe(({ kind }) => {
    if (kind === "event") host.close().then(closed.resolve, closed.reject);
  });
  const result = await host.manage("event", event);
  assert("triggers" in result);
  const id = result.triggers[0].lastId;
  assert(id);
  await closed.promise;
  assert.deepEqual(await f.calls(), []);
  host = await f.open();
  await host.manage("subscribe", { name: "new", objects: ["A"], actions: ["sample"],
    when: { event: "changed" }, request: { run: { $sample: "new" } } });
  assert.equal((await wait(host, 1))[0].id, id);
  assert.deepEqual(await f.calls(), [1]);
  await host.control(id, "cleanup");
  await host.close();
  host = await f.open();
  await host.manage("event", event);
  assert.equal((await host.list(0, 10)).total, 0);
  await host.manage("event", { ...event, sequence: 2 });
  const rows = await wait(host, 2);
  assert.deepEqual(rows.map(row => row.trigger?.name).sort(), ["new", "update"]);
  assert(rows.every(row => row.id !== id));
  assert.deepEqual((await f.calls()).sort(), [1, 2, "new"]);
});

test("已外发但无续查入口，重启与旧事件不能让同一轮再次外发", async t => {
  const f = await fixture(t, `
    send:
      objects: [A]
      when: {event: changed}
      request: {run: {$uncertain: $trigger.round}}
  `);
  let host = await f.open({ update: grant("send", ["uncertain"], "changed") });
  await host.manage("event", event);
  const [first] = await wait(host, 1, ([row]) => row.status === "unconfirmed");
  await host.close();
  host = await f.open();
  await host.manage("event", event);
  const [restored] = await wait(host, 1, ([row]) => row.status === "unconfirmed");
  assert.equal(restored.id, first.id);
  assert.deepEqual(await f.calls(), [1]);
});
