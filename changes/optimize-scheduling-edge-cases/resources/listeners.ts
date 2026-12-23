import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { registerHooks } from "node:module";
import { createLifecycle } from "../../../packages/runtime/lifecycle.ts";
import { createRuntime, type Runtime } from "../../../packages/runtime/runtime.ts";
import { createScheduler } from "../../../src/scheduler.ts";

type Scheduler = ReturnType<typeof createScheduler> & {
  probe?: {
    waiting: Map<string, Set<() => void>>;
    claimWaiters: Map<string, Set<() => void>>;
    requests: Map<string, unknown>;
  };
};

// 只给内存副本开放观察点；另跑原模块，核对两边的动作结果、通知和结算。
async function observedScheduler() {
  const probe = import.meta.resolve("../../../src/scheduler.ts") + "?observe-listeners";
  const hooks = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== probe) return result;
    assert(result.source);
    const source = typeof result.source === "string" ? result.source : new TextDecoder().decode(result.source);
    const site = "...dispatchAPI, subscribe,";
    assert.equal(source.split(site).length, 2, "调度入口变化，请复核探针");
    return { ...result, source: source.replace(site, site + " probe: { waiting, claimWaiters, requests },") };
  } });
  try {
    const module: typeof import("../../../src/scheduler.ts") = await import(probe);
    assert.notEqual(module.createScheduler, createScheduler);
    return module.createScheduler;
  } finally {
    hooks.deregister();
  }
}

const listeners = (signal: AbortSignal) => getEventListeners(signal, "abort").length;
const limits = { ram: 16, gpu: 1, cpu: 1 };
const gpu = { gpu: 1 };

async function exercise(create: typeof createScheduler, idle: number, rounds: number) {
  const scheduler: Scheduler = create(limits);
  const { probe, usage, available, setLimit } = scheduler;
  assert.equal(!!probe, create !== createScheduler);
  let reads = 0;
  if (probe) {
    const get = probe.waiting.get.bind(probe.waiting);
    probe.waiting.get = key => { reads++; return get(key); };
  }
  const resources = { scheduler, usage, available, setLimit, initialLimits: limits };
  const view = { holder: "client", signal: new AbortController().signal };
  const app = createLifecycle({
    cache: { scope: "use", uses: { ram: 1 }, create() { throw new Error("启动失败，释放未确认"); } },
    model: { scope: "use", uses: gpu, create() {}, stop() { return "unconfirmed"; } },
  }, { resources });
  for (let i = 0; i < idle; i++) await assert.rejects(app.acquire("cache", view), { stage: "create" });

  function check(waiting: 0 | 1, queued: 0 | 1 = 0) {
    if (!probe) return;
    const groups = [...probe.waiting.values()];
    assert.equal(groups.length, waiting * 2, "同一回调按调用号和 GPU 各登记一次");
    assert.equal(new Set(groups.flatMap(group => [...group])).size, waiting, "旧监听未撤下或当前监听缺失");
    assert.equal(probe.waiting.has("shared:gpu"), !!waiting);
    assert.equal(probe.claimWaiters.size, 0, "实际占用不足，无队列保护");
    assert.equal(probe.requests.size, queued);
  }

  let notifications = 0, grants = 0, peers = 0;
  const signals: AbortSignal[] = [];
  const runtime: Runtime = createRuntime({ resources, plugins: {
    exit(_, ctx) {
      signals.push(ctx.signal);
      for (let i = 0; i < 2; i++) {
        assert(!ctx.setUsage(gpu).ok);
        check(1);
      }
      return null; // 不调用 wait，退出仍须撤下最后一次监听。
    },
    cpu: { uses: { cpu: 1 }, default() { return ++peers; } },
    async retry(ticket, ctx) {
      assert(typeof ticket === "string");
      signals.push(ctx.signal);
      const initial = listeners(ctx.signal);
      const id = "request-" + grants;
      const request = ctx.requestUsage(gpu, { id, signal: view.signal });
      check(0, 1);
      assert.equal(listeners(view.signal), 1);
      assert.equal(listeners(ctx.signal), initial + 1);
      assert.equal(ctx.cancelUsage(id), "cancelled");
      await assert.rejects(request, { code: "cancelled" });
      check(0);
      assert.equal(listeners(view.signal), 0);
      assert.equal(listeners(ctx.signal), initial);

      assert(!ctx.setUsage(gpu).ok);
      const ready = ctx.wait().then(() => notifications++);
      check(1);
      assert.equal(listeners(ctx.signal), initial + 1);
      assert.equal(await runtime.call("cpu", null), grants + 1);
      assert.equal(notifications, grants, "独立池的获配和归还不应通知重试");
      assert.deepEqual(usage(), { ram: idle, gpu: 1, cpu: 0 });
      check(1);
      assert(app.confirmReleased(ticket));
      assert(!app.confirmReleased(ticket));
      await ready;
      check(0);
      assert.equal(listeners(ctx.signal), initial);
      assert.equal(usage().gpu, 0, "通知不等于获配");
      assert(ctx.setUsage(gpu).ok);
      assert.equal(usage().gpu, 1);
      return ++grants;
    },
  } });

  const lookups = { exit: 0, retry: 0, confirmRAM: 0 };
  for (let i = 0; i < rounds; i++) {
    const lease = await app.acquire("model", view);
    assert.equal(listeners(view.signal), 1);
    await assert.rejects(lease.release(), { stage: "stop" });
    assert.equal(listeners(view.signal), 0);
    const [model] = app.inspect().find(row => row.name === "model")!.instances;
    assert(model.ticket && model.state === "unconfirmed");
    assert.deepEqual(usage(), { ram: idle, gpu: 1, cpu: 0 });
    reads = 0;
    await runtime.call("exit", null);
    lookups.exit += reads;
    check(0);
    reads = 0;
    assert.equal(await runtime.call("retry", model.ticket), i + 1);
    lookups.retry += reads;
    check(0);
    for (const signal of signals.splice(0)) assert.equal(listeners(signal), 0);
    assert.equal(listeners(view.signal), 0);
    assert.deepEqual(usage(), { ram: idle, gpu: 0, cpu: 0 });
    assert.equal([...scheduler.registrations()].length, idle);
  }
  await runtime.close();
  await app.close();
  const retained = app.inspect().flatMap(row => row.instances);
  assert.equal(retained.length, idle);
  reads = 0;
  for (const row of retained) assert(row.stage === "create" && row.ticket && app.confirmReleased(row.ticket));
  lookups.confirmRAM = reads;
  assert(app.inspect().every(row => !row.instances.length));
  check(0);
  assert.equal([...scheduler.registrations()].length, 0);
  assert.deepEqual(usage(), { ram: 0, gpu: 0, cpu: 0 });
  return { result: { idle, rounds, peers, notifications, grants, retained: retained.length }, lookups };
}

const observed = await observedScheduler();
const samples = [];
for (const [idle, rounds] of [[0, 4], [1, 4], [4, 4], [16, 4], [4, 1], [4, 16]]) {
  const sample = await exercise(observed, idle, rounds);
  assert.deepEqual(sample.result, (await exercise(createScheduler, idle, rounds)).result);
  assert(sample.lookups.exit > 0 && sample.lookups.retry > 0, "未观察到等待索引访问");
  samples.push({ ...sample.result, ...sample.lookups });
}
console.table(samples);
