import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import type { Admission, Context, Quotas } from "../../../src/model.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { createScheduler } from "../../../src/scheduler.ts";

function empty() {
  return { scans: 0, lookups: 0, proofs: 0, sources: 0, refs: 0, reads: 0, cuts: 0, checks: 0 };
}
type Index = Map<unknown, Set<unknown>>;
type Create = (...args: Parameters<typeof createScheduler>) => ReturnType<typeof createScheduler> & {
  probe?: { indexes: Index[]; cost: ReturnType<typeof empty> };
};

// 旧 JR 适配与旧内核一起加载，其他 JR 依赖和动作驱动保持相同。只改进程内副本。
async function observed(old: boolean): Promise<Create> {
  const root = new URL("../../../", import.meta.url);
  const core = new URL("vendor/scheduler-core/", root);
  const scheduler = new URL("src/scheduler.ts", root).href;
  const suffix = old ? "?before-delivery" : "?after-delivery";
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (context.parentURL?.endsWith(suffix) && result.url.startsWith(core.href)) result.url += suffix;
      return result;
    },
    load(url, context, next) {
      if (!url.endsWith(suffix)) return next(url, context);
      const path = url.slice(0, -suffix.length);
      const host = path === scheduler, repo = host ? root : core;
      const file = path.slice(repo.href.length);
      let source = old ? execFileSync("git", ["show", (host ? "0ee4cf6:" : "6d2e029:") + file],
        { cwd: repo, encoding: "utf8" }) : readFileSync(new URL(path), "utf8");
      function after(site: string, counters: string) {
        assert.equal(source.split(site).length, 2, "请复核计数位置：" + site);
        source = source.replace(site, site + " " + counters);
      }
      if (host) {
        source += '\nimport { cost } from "../vendor/scheduler-core/src/state.ts";';
        const indexes = old ? "waiting, claimWaiters" : "waiting, retries, contributors";
        after("...dispatchAPI, subscribe,", "probe: { indexes: [" + indexes + "], cost },");
        if (old) {
          after("for (const key of state.pendingUsageIds(name)) {", "cost.scans++;");
          after('for (const key of state.query({ uses: name, status: "pending" })) {', "cost.scans++;");
          after("const row = state.queuedUsage(id)!;", "cost.scans++;");
        } else after("for (const key of state.usageRetryChanges(delta, changed?.names ?? [])) {", "cost.lookups++;");
      } else if (file === "src/queue.ts") {
        source += "\nexport const cost = " + JSON.stringify(empty()) + ";";
        after("for (const id of this.increasing(name)) {", "cost.cuts++;");
      } else if (file === "src/state.ts") {
        source += '\nimport { cost } from "./queue.ts"; export { cost };';
        after("for (const [name, amount] of Object.entries(task.uses)) {", "cost.checks++;");
        if (!old) {
          after("contributors?.push(entry);", "if (contributors) cost.refs++;");
          after("#retryProof(contributors: Candidate[]) {", "cost.proofs++;");
          after("#retryKeys({ task }: Candidate) {", "cost.sources++;");
          after("for (const name of Object.keys(task.uses))", "cost.reads++,");
        }
      }
      return { shortCircuit: true, format: "module-typescript", source };
    },
  });
  try {
    return (await import(scheduler + suffix)).createScheduler;
  } finally {
    hooks.deregister();
  }
}

// 让组合申请处于“已续跑，尚未接回原申请”的真实状态。所有动作在计数前取完空票。
async function enter(queue: ReturnType<Create>, id: string, target?: Quotas) {
  const start = Promise.withResolvers<Context>(), end = Promise.withResolvers<void>();
  async function hold(_: unknown, ctx: Context) {
    start.resolve(ctx);
    await end.promise;
    return null;
  }
  const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
    async default(input, ctx) {
      if (!target) return hold(input, ctx);
      await ctx.save(id);
      await Promise.race([ctx.requestUsage(target, { id }), Promise.reject(new Error("断线"))]);
    },
    resume: hold,
  } }]]), [], queue);
  const run = () => runtime.run([{ id, action: "work", input: id, sources: {} }], id);
  if (target) await assert.rejects(run(), /断线/);
  const done = run();
  const ctx = await Promise.race([start.promise, done.then(() => assert.fail("动作未进入"))]);
  return { ctx, async exit() { end.resolve(); await done; } };
}

type Shape = {
  h: number; p: number; g: number; w: number; disk?: number;
  mixed?: boolean; spread?: boolean; all?: boolean; omit?: boolean;
};
async function run(create: Create, { h, p, g, w, disk = 0, mixed, spread, all, omit }: Shape, exit = false) {
  const names = Array.from({ length: p }, (_, i) => "p" + i);
  const pools = (amount: number) => Object.fromEntries(names.map(name => [name, amount]));
  const queue = create({ ...pools(omit ? h - 1 : h), disk: disk + 1, aux: 1 });
  const { probe } = queue;
  const cost = probe?.cost ?? empty();
  const members = (index: Index) => [...index.values()].reduce((sum, row) => sum + row.size, 0);
  const live = () => probe?.indexes.reduce((sum, index) => sum + members(index), 0) ?? 0;
  const owners = [], peers: Awaited<ReturnType<typeof enter>>[] = [];
  for (const name of [...names, "disk", "aux"]) queue.pauseLimit(name, true);
  for (let i = 0; i < h; i++) {
    const target: Quotas = mixed && i === 1 ? { p0: 1, aux: 1 } : pools(1);
    if (omit) delete target[names[i]];
    owners.push(await enter(queue, "owner" + i, target));
  }
  for (let i = 0; i < disk; i++) owners.push(await enter(queue, "disk" + i, { disk: 1 }));
  for (let i = 0; i < w; i++) peers.push(await enter(queue, "peer" + i));
  for (const name of [...names, "disk"]) queue.pauseLimit(name, false);
  const responses: Admission[] = [], woke: number[] = [];
  const listeners = () => peers.reduce((n, { ctx }) => n + getEventListeners(ctx.signal, "abort").length, 0);
  const initial = listeners();
  const target = (i: number) => all && !i ? pools(1) : { [names[i % g]]: mixed && !i ? 2 : 1 };
  function deny(i: number) {
    const result = peers[i].ctx.setUsage(target(i));
    assert(!result.ok && !result.paused && result.reasons.length === (all && !i ? p : 1));
    responses.push(result);
  }
  Object.assign(cost, empty());
  const before = queue.admissionChecks;
  if (w) deny(0);
  const first = queue.admissionChecks - before;
  const firstReads = cost.reads;
  if (!mixed) for (let i = 1; i < w; i++) {
    if (spread) queue.setLimit("disk", i + 1);
    deny(i);
  }
  const rest = queue.admissionChecks - before - first;
  const build = { ...cost, firstReads, live: live() };
  for (let i = 0; i < disk; i++) queue.setLimit("disk", disk - i);
  assert.equal(queue.admissionChecks, before + first + rest);
  assert.equal(live(), build.live, "无关降额不应唤醒等待者");
  const noise = { scans: cost.scans, lookups: cost.lookups, cuts: cost.cuts };
  if (mixed) queue.pauseLimit("aux", false); // 第二份竞争现在才合格。
  if (mixed || (disk && w)) deny(w - 1);
  const across = queue.admissionChecks - before - first - rest;
  const retained = live(), rebuilt = cost.proofs - build.proofs, signals = listeners() - initial;
  let last = 0, notified = 0;
  if (exit) {
    for (const peer of peers) {
      const active = live();
      await peer.exit();
      last = active - live();
    }
  } else {
    const waits = peers.map(({ ctx }, i) => ctx.wait().then(() => woke.push(i)));
    await setImmediate();
    assert.equal(woke.length, 0);
    assert.equal(queue.cancelUsage(mixed ? "owner1" : "owner0"), "cancelled");
    await setImmediate();
    assert(!queue.hasUsage);
    for (let i = mixed || omit ? 1 : 0; i < w; i++) assert(woke.includes(i));
    if (!mixed && !omit) assert.equal(live(), 0, "已通知仍保留登记");
    notified = woke.length;
    if (mixed) deny(0);
    if (w) {
      assert(peers[w - 1].ctx.setUsage(target(w - 1)).ok);
      assert.equal(queue.usage()[names[(w - 1) % g]], 1);
    }
    await Promise.all(waits);
    for (const peer of peers) await peer.exit();
  }
  if (probe) assert(probe.indexes.every(index => !index.size), "退出后仍有登记");
  assert.equal(listeners(), 0, "退出后仍有中止监听");
  for (const owner of owners) await owner.exit();
  assert(!queue.hasUsage && !queue.admissionQueue().entries.length);
  return { responses, notified, first, rest, across, ...build, ...noise, retained, signals, rebuilt, last };
}

const baseline = await observed(true);
const candidate = await observed(false);
async function measure(name: string, n: number, shape: Shape) {
  const old = await run(baseline, shape), next = await run(candidate, shape);
  const actual = await run(createScheduler, shape);
  assert.deepEqual(next.responses, old.responses);
  assert.deepEqual(next.responses, actual.responses);
  assert.equal(next.notified, actual.notified);
  for (const phase of ["first", "rest", "across"] as const) {
    assert.equal(next[phase], old[phase]);
    assert.equal(next[phase], actual[phase]);
  }
  if (shape.all) {
    assert.equal(next.rest, 0, "同修订先试整组后，不应再检查各池候选");
    assert.equal(next.reads, next.checks, "只为每个合格贡献者展开一次净增池");
  }
  if (shape.disk) {
    assert.equal(old.cuts, n * n);
    assert.equal(next.cuts, old.cuts);
    assert.equal(old.scans, shape.w ? n * n : 0);
    assert.equal(next.lookups, shape.w ? n : 0);
  }
  const leave = await run(candidate, shape, true);
  const prior = await run(baseline, shape, true);
  return {
    name, n, checks: [next.first, next.rest, next.across].join("/"), cuts: next.cuts,
    pools: old.checks + "/" + next.checks, refs: next.refs,
    probes: old.scans + "/" + next.lookups, proof: [next.proofs, next.sources, next.rebuilt].join("/"),
    reads: next.firstReads + "/" + next.reads, live: old.retained + "/" + next.retained,
    signals: old.signals + "/" + next.signals, last: prior.last + "/" + leave.last, wake: old.notified + "/" + next.notified,
  };
}

const rows = [];
for (const n of [1, 2, 4, 8, 16]) {
  const one = { h: 1, p: 1, g: 1, w: 1 };
  rows.push(await measure("无监听", n, { ...one, disk: n, w: 0 }));
  rows.push(await measure("独立降额", n, { ...one, disk: n }));
  if (n === 1) continue;
  rows.push(await measure("一票等同池", n, { ...one, p: n, w: n }));
  rows.push(await measure("一票分池等", n, { ...one, p: n, g: n, w: n }));
  rows.push(await measure("同池同版", n, { ...one, h: n, w: n }));
  rows.push(await measure("同池异版", n, { ...one, h: n, w: n, spread: true }));
  rows.push(await measure("稠密组合", n, { h: n, p: n, g: n, w: n }));
  rows.push(await measure("先试整组", n, { h: n, p: n, g: n, w: n, all: true }));
  rows.push(await measure("各缺一池", n, { h: n, p: n, g: n, w: n, all: true, omit: true }));
}
rows.push(await measure("同池异量", 2, { h: 2, p: 1, g: 1, w: 2, mixed: true }));
console.table(rows);
