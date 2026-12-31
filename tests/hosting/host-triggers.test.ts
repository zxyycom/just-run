import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Json } from "../../plugins/contracts/model.ts";
import { hostFixture, type Host } from "../support/host.ts";

const minute = 60_000;
const grant = (rule: string, actions = ["sample"], source?: string) => ({ manifest: "./jr.yaml", rule, actions, source });
const legacyGrant = ({ rule, actions, source }: ReturnType<typeof grant>) => ({ project: "jr.yaml", rule, actions, source });
const admin = (host: Host, action: string, name: string) => host.manage(action + "-trigger", { name });
const worker = { module: "./actions.mjs#worker", uses: { cpu: 1 } };

async function fixture(t: TestContext, yaml: string, plugins: Record<string, Json> = { sample: "./actions.mjs" }) {
  const { file, open: start, close } = await hostFixture(t);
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
    export default input => { sent(input); return input; };
    export function policy(input) {
      sent(input);
      return {nextAt: input.object === "A" && input.round === 1 ? 180000 : null};
    }
    export async function worker(input, ctx) {
      sent(input);
      if (input === "manual" || (input.object === "A" && input.round === 1)) {
        process.emit("jr-trigger-started");
        if (!ctx.signal.aborted) await once(ctx.signal, "abort");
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
  const init = { limits: { cpu: 1, budget: 100 }, plugins };
  async function open(triggers?: Record<string, ReturnType<typeof grant | typeof legacyGrant>>, catalog?: object) {
    if (triggers) await writeFile(file("config.json"), JSON.stringify({ state: "state.json", log: "events.log", init, triggers, catalog }));
    return start("config.json", clock);
  }
  return {
    file, open, close,
    calls: async () => (await readFile(file("calls"), "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as unknown),
    tick(to: number) {
      now = to;
      for (const [wake, at] of [...armed]) if (at <= now && armed.delete(wake)) wake();
    },
    deadlines: () => [...armed.values()],
  };
}

type Row = Awaited<ReturnType<Host["query"]>>;
async function wait(host: Host, count: number, ready = (items: Row[]) => items.every(row => row.status === "done")) {
  const end = performance.now() + 5000;
  for (;;) {
    const { items, total } = await host.list(0, 100);
    assert(total <= count, "出现额外批次：" + JSON.stringify(items));
    if (total === count && items.length === count && ready(items)) return items;
    if (performance.now() >= end) assert.fail("等待 " + count + " 个回执超时：" + JSON.stringify(items));
    await delay(5);
  }
}

test("触发授权覆盖嵌套动作、来源与对象", async t => {
  const f = await fixture(t, `
    nested:
      objects: [A]
      when: {event: changed}
      request: {run: {$sample: {from: {$worker: x}}}}
  `, { sample: { module: "./actions.mjs", slots: ["/from"] }, worker });
  await assert.rejects(f.open({ x: grant("nested", ["sample"], "changed") }), /未绑定实例/);
  await assert.rejects(f.open({ x: grant("nested", ["sample", "worker"], "other") }), /来源未授权/);
  const host = await f.open({ x: grant("nested", ["sample", "worker"], "changed") });
  await assert.rejects(host.manage("event", { source: "changed", object: "B", sequence: 1 }), { statusCode: 404 });
});

test("同一策略让 A 提前、B 停检；旧唤醒不重发", async t => {
  const f = await fixture(t, `
    check:
      objects: [A, B]
      when: {at: 0, every: 600000, policy: true}
      request: {run: {$policy: {object: $trigger.object, round: $trigger.round}}}
  `, { policy: "./actions.mjs#policy" });
  let host = await f.open({ policy: grant("check", ["policy"]) });
  await wait(host, 2);
  f.tick(3 * minute);
  const rows = await wait(host, 3);
  assert.partialDeepStrictEqual(rows.find(row => row.trigger?.round === 2)?.trigger, { object: "A", at: 3 * minute });
  await f.close();
  f.tick(10 * minute);
  // 旧定时器已撤销，单纯推进空时钟不能证明旧计划失效；重启会实际复核到期轮次。
  host = await f.open();
  assert.equal((await host.list(0, 10)).total, 3);
  const calls = await f.calls();
  assert.deepEqual(new Set(calls.slice(0, 2)), new Set([{ object: "A", round: 1 }, { object: "B", round: 1 }]));
  assert.deepEqual(calls.slice(2), [{ object: "A", round: 2 }]);
});

test("防抖窗口按对象跨重启，同一序号不延迟提交", async t => {
  const f = await fixture(t, `
    edit:
      objects: [A, B]
      when: {event: changed, debounce: 10000}
      request: {run: {$sample: $trigger.object}}
  `);
  let host = await f.open({ edits: grant("edit", ["sample"], "changed") });
  const event = (object: string, sequence: number) => host.manage("event", { source: "changed", object, sequence });
  await event("A", 0);
  f.tick(2000);
  await event("B", 0);
  f.tick(4000);
  await event("A", 1);
  await f.close();
  host = await f.open();
  f.tick(8000);
  await event("A", 1);
  assert.deepEqual(f.deadlines(), [12000]);
  f.tick(12000);
  await wait(host, 1);
  f.tick(14000);
  await wait(host, 2);
  assert.deepEqual(await f.calls(), ["B", "A"]);
});

test("额度同步 100 → 10 → 100 不漏报，提醒不能反过来占用被监测额度", async t => {
  const f = await fixture(t, `
    low:
      objects: [pool]
      when: {available: budget, below: 20, reset: 30}
      request: {run: {$warn: $trigger.value}}
  `, { pulse: "./actions.mjs#pulse", warn: "./actions.mjs#warn" });
  const host = await f.open({ low: grant("low", ["warn"], "budget") });
  await assert.rejects(host.manage("observe", { source: "budget", object: "pool", sequence: 99, value: 9 }), { statusCode: 404 });
  await host.manage("set-limit", { name: "budget", value: 5, dryRun: true });
  await host.submit("pulse", { run: { $pulse: {} } });
  const rows = await wait(host, 2);
  assert.partialDeepStrictEqual(rows.find(row => row.trigger?.name === "low"), { items: [{ result: false }] },
    "提醒不能动态占用刚刚归还的额度");
  assert.partialDeepStrictEqual(await host.query("pulse"), { items: [{ result: [true, true] }] });
  await host.manage("set-limit", { name: "budget", value: 0 });
  await wait(host, 3);
  assert.deepEqual(await f.calls(), [10, 0]);
});

test("手动与巡检竞争同一额度；A 执行中、B 批次暂停，迟醒时各自只补最新待办", async t => {
  const f = await fixture(t, `
    work:
      objects: [A, B]
      when: {at: 5000, every: 5000}
      request: {run: {$worker: {object: $trigger.object, round: $trigger.round}}}
  `, { worker });
  let host = await f.open({ poll: grant("work", ["worker"]) });
  const started = () => once(process, "jr-trigger-started", { signal: AbortSignal.timeout(5000) });
  await Promise.all([started(), host.submit("manual", { run: { $worker: "manual" } })]);
  f.tick(5000);
  const blocked = await wait(host, 3, rows => rows.every(row => row.id === "manual" || row.items[0].reasons.length));
  const cpu = { name: "cpu", scope: "shared", used: 1, limit: 1, amount: 1 };
  assert.deepEqual(blocked.map(row => [row.trigger?.object ?? row.id, row.items[0].reasons]),
    [["manual", []], ["A", [cpu]], ["B", [cpu]]], "同刻按声明顺序登记，同名任务项的等待原因不能串批");
  const [, a, b] = blocked;
  assert.deepEqual(await f.calls(), ["manual"]);
  await host.control(b.id, "pause");
  await Promise.all([started(), host.control("manual", "stop")]);
  f.tick(10000);
  const info = await host.manage("inspect", {});
  assert("triggers" in info);
  assert.deepEqual(info.triggers.map(row => row.pending), [10000, 10000], "先确认两份待办均已产生，再推进下一轮");
  f.tick(16000);
  assert.equal((await host.list(0, 10)).total, 3);
  await host.control(a.id, "stop");
  await wait(host, 4, rows => rows.some(row => row.trigger?.object === "A" && row.trigger.round === 3 && row.status === "done"));
  await f.close();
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

test("直接模块同版换件不求值，越界待办保留原值，不能交给新版本代发", async t => {
  const f = await fixture(t, `
    low:
      objects: [A]
      when: {source: ledger, below: 20, reset: 30}
      request: {run: {$sample: $trigger.value}}
  `);
  const module = f.file("old.mjs");
  const original = 'import sample from "./actions.mjs"; export default value => sample("old:" + value);';
  await writeFile(module, original);
  let host = await f.open({ low: grant("low", ["sample"], "ledger") }, {
    original: { module: "./old.mjs", version: "1" }, next: { module: "./actions.mjs", version: "2" },
  });
  await host.manage("register", { name: "sample", alias: "original" });
  await f.close();
  await writeFile(module, 'import sample from "./actions.mjs"; sample("误载"); export default sample;');
  host = await f.open();
  for (const [sequence, value] of [20, 19, 21, 19, 30, 17].entries()) {
    await host.manage("observe", { source: "ledger", object: "A", sequence, value });
  }
  await host.manage("register", { name: "sample", alias: "next" });
  host = await f.open();
  assert.equal((await host.list(0, 10)).total, 0);
  await f.close();
  await writeFile(module, original);
  host = await f.open();
  const rows = await wait(host, 2);
  assert.deepEqual(rows.map(row => row.items[0].version), ["1", "1"]);
  assert.deepEqual(await f.calls(), ["old:19", "old:17"]);
});

test("拒绝用占用被监测额度的候选替换告警动作", async t => {
  const f = await fixture(t, `
    low: {objects: [A], when: {available: cpu, below: 1, reset: 1}, request: {run: {$sample: alert}}}
  `);
  const host = await f.open({ warn: grant("low", ["sample"], "cpu") },
    { bad: { module: "./actions.mjs", version: "bad", uses: { cpu: 1 } } });
  await assert.rejects(host.manage("register", { name: "sample", alias: "bad" }), { statusCode: 409 });
  await host.manage("set-limit", { name: "cpu", value: 0 });
  await wait(host, 1);
  assert.deepEqual(await f.calls(), ["alert"]);
});

test("从 project 迁到等价 manifest 路径不重放清理过的单次和事件，也不绕过暂停、停用", async t => {
  const f = await fixture(t, immediate + `
    once: {objects: [A], when: {at: 0}, request: {run: {$sample: once}}}
    later: {objects: [A], when: {at: 100}, request: {run: {$sample: later}}}
  `);
  const grants = { once: grant("once"), ...change, paused: grant("later"), off: grant("later") };
  let host = await f.open(Object.fromEntries(Object.entries(grants).map(([name, spec]) => [name, legacyGrant(spec)])));
  await host.manage("event", event);
  for (const row of await wait(host, 2)) await host.control(row.id, "cleanup");
  await admin(host, "pause", "paused");
  await admin(host, "disable", "off");
  await f.close();
  f.tick(100);
  host = await f.open(grants);
  const info = await host.manage("inspect", {});
  assert("triggers" in info);
  assert.deepEqual(Object.fromEntries(info.triggers.map(r => [r.name, [r.enabled, r.paused]])), {
    once: [true, false], update: [true, false], paused: [true, true], off: [false, true],
  });
  await host.manage("event", event);
  assert.equal((await host.list(0, 10)).total, 0);
  assert.deepEqual((await f.calls()).sort(), [1, "once"]);
});

test("旧状态须启用；保存失败不外发，恢复最后有效快照仍可接收同一事件", async t => {
  const f = await fixture(t, immediate);
  await f.open({});
  await f.close();
  let host = await f.open(change);
  await assert.rejects(host.manage("event", event), { statusCode: 404 });
  await admin(host, "enable", "update");
  const state = f.file("state.json");
  await rename(state, f.file("valid"));
  await mkdir(state);
  await assert.rejects(host.manage("event", event), { statusCode: 503 });
  await assert.rejects(f.close(), /保存失败/);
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
  const { cursor: after } = await host.batchEventTail();
  const closed = Promise.withResolvers<void>();
  host.subscribe(({ kind }) => {
    if (kind === "event") f.close().then(closed.resolve, closed.reject);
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
  await f.close();
  host = await f.open();
  await host.manage("event", event);
  assert.equal((await host.list(0, 10)).total, 0);
  await host.manage("event", { ...event, sequence: 2 });
  const rows = await wait(host, 2);
  assert.deepEqual(rows.map(row => row.trigger?.name).sort(), ["new", "update"]);
  assert(rows.every(row => row.id !== id));
  assert.deepEqual((await f.calls()).sort(), [1, 2, "new"]);
  const { items } = await host.batchEvents({ after });
  assert.deepEqual(items.filter(row => row.id === id).map(row => row.kind), ["accepted", "settled", "removed"]);
  // 同一次上报触发两批。两次接管都须在第一项派发前提交，结算顺序由实际返回决定。
  assert.deepEqual(items.slice(3, 5).map(row => [row.kind, row.submissionId]), rows.map(row => ["accepted", row.submissionId]));
  assert.deepEqual(items.slice(5).map(row => [row.kind, row.id]).sort(), rows.map(row => ["settled", row.id]).sort());
});

test("已外发但无续查入口，重启与旧事件不能让同一轮再次外发", async t => {
  const f = await fixture(t, `
    send:
      objects: [A]
      when: {event: changed}
      request: {run: {$uncertain: $trigger.round}}
  `, { uncertain: "./actions.mjs#uncertain" });
  let host = await f.open({ update: grant("send", ["uncertain"], "changed") });
  const { cursor: after } = await host.batchEventTail();
  await host.manage("event", event);
  const [first] = await wait(host, 1, ([row]) => row.status === "unconfirmed");
  await f.close();
  host = await f.open();
  await host.manage("event", event);
  const [restored] = await wait(host, 1, ([row]) => row.status === "unconfirmed");
  assert.equal(restored.id, first.id);
  assert.deepEqual(await f.calls(), [1]);
  assert.deepEqual((await host.batchEvents({ after })).items.map(row => row.kind), ["accepted"], "受理不明不是整批结算");
});
