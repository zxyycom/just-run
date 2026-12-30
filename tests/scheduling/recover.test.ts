import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { asJson } from "../../plugins/contracts/json.ts";
import { compose, object, type Binding, type Json, type Task } from "../../plugins/contracts/model.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { createScheduler } from "../../plugins/execution/scheduling/scheduler.ts";

function job(id: string): Task {
  return { id, input: id, action: "work", sources: {} };
}

function restore(encoded: string) {
  const snapshot: unknown = JSON.parse(encoded);
  assert(object(snapshot));
  const { queue, calls } = snapshot;
  const scheduler = createScheduler({}, queue);
  return { scheduler, runtime: createRuntime(new Map(), asJson(calls, "calls"), scheduler) };
}

test("调度快照拒绝无版本、旧准入版本和带 priority 的旧批次策略", () => {
  const queue = createScheduler({});
  queue.check([], new Map(), "old", {});
  assert.doesNotThrow(() => createScheduler({}, queue.snapshot()));
  const { admissionVersion, ...legacy } = queue.snapshot();
  assert.equal(admissionVersion, 3);
  assert.throws(() => createScheduler({}, { ...legacy, admissionVersion: 2 }), /准入版本/);
  assert.throws(() => createScheduler({}, legacy), /准入版本/);
  const policies = legacy.policies.map(row => ({ ...row, policy: { ...row.policy, priority: 0 } }));
  assert.throws(() => createScheduler({}, { ...legacy, admissionVersion, policies }), /\/schedule\/priority/);
});

test("恢复只退役旧快照中失去策略的批内池，再次重开不改修订", () => {
  const queue = createScheduler({ cpu: 2, gpu: 1 });
  queue.check([], new Map(), "keep", { limits: { cpu: 1 } });
  const keep = queue.snapshot();
  queue.check([], new Map(), "old", { limits: { cpu: 1, gpu: 0 } });
  // 旧版整批清理只移除策略；保留原内核快照及其校验值。
  const old = { ...queue.snapshot(), policies: keep.policies };
  const migrated = createScheduler({}, old).snapshot();
  assert.deepEqual(migrated.state.limits, keep.state.limits);
  assert.equal(migrated.state.revision, old.state.revision + 1);
  assert.deepEqual(createScheduler({}, migrated).snapshot(), migrated);
});

test("临时共享需求退出后，原实例和恢复实例的整批控制产生相同调度快照", t => {
  const queue = createScheduler({});
  const tasks = ["A", "B"].map(job);
  queue.check(tasks, new Map([["work", { version: "1", plugin: { default: () => null } }]]), "batch", {});
  queue.stage("batch", tasks, {});
  const [a, b] = tasks.map(({ id }) => {
    const callId = queue.initialKey("batch", id)!;
    queue.watch({ callId, path: ["batch", id], root: true, signal: t.signal });
    return callId;
  });
  // B 曾经也需要 A。撤掉这条边后，两份工作独立，但原实例可能仍先求 B 再求 A。
  const leave = queue.watch({ callId: a, parentCallId: b, path: ["batch", "B", "child"], root: false, signal: t.signal });
  leave();
  const restored = createScheduler({}, queue.snapshot());
  for (const status of ["paused", "pending"]) {
    for (const q of [queue, restored]) {
      if (status === "paused") q.block("batch");
      else q.unblock("batch");
      assert.deepEqual(q.admissionQueue().entries.map(row => [row.id, row.status]), [["A", status], ["B", status]]);
    }
    assert.deepEqual(queue.snapshot(), restored.snapshot());
  }
});

test("并发接回只续查一次，最后引用清理前不能重新外发", { timeout: 5000 }, async () => {
  const events: string[] = [];
  const registry = new Map<string, Binding>([["work", {
    version: "1", uses: { remote: 1 },
    plugin: {
      key: input => input,
      async default(input, ctx) {
        events.push("发:" + input);
        if (events.length > 1) return "new";
        await ctx.save("17");
        throw new Error("回包中断");
      },
      resume(progress) { events.push("查:" + progress); return progress; },
    },
  }]]);
  const queue = createScheduler({ remote: 1 });
  const first = createRuntime(registry, [], queue);
  await assert.rejects(first.run([job("A")], "old"), /回包中断/);
  const scheduler = createScheduler({}, queue.snapshot());
  const runtime = createRuntime(registry, first.snapshot(), scheduler);
  const run = (batch: string) => runtime.run([job("A")], batch);
  const results = await Promise.all([run("old"), run("old")]);
  assert.deepEqual(results.map(rows => rows[0].result), ["17", "17"]);
  assert.equal(scheduler.usage().remote, 0);
  const newer = new Map([["work", { version: "2", plugin: { key: (x: Json) => x, default: () => "v2" } }]]);
  assert.equal((await runtime.run([job("A")], "v2", undefined, {}, newer))[0].result, "v2");
  assert.equal((await run("alias"))[0].result, "17");
  assert.throws(() => runtime.cleanup("old"), /引用/);
  runtime.cleanup("alias");
  runtime.cleanup("old");
  scheduler.disposeBatch("old");
  assert.equal((await run("again"))[0].result, "new");
  assert.deepEqual(events, ["发:A", "查:17", "发:A"]);
});

test("额度恢复当轮唯一未暂停的等待者退出，剩余等待者恢复前不得派发", { timeout: 5000 }, async t => {
  const queue = createScheduler({ slot: 1 });
  queue.pauseLimit("slot", true);
  let starts = 0;
  const runtime = createRuntime(new Map<string, Binding>([["work", {
    version: "1", uses: { slot: 1 }, plugin: { key: x => x, default: () => ++starts },
  }]]), [], queue);
  const user = new AbortController();
  const stopped = assert.rejects(runtime.run([job("p")], "A", user.signal), /取消/);
  const remaining = runtime.run([job("p")], "B");
  while (runtime.status("A", "p") !== "queued" || runtime.status("B", "p") !== "queued") await setImmediate(undefined, { signal: t.signal });
  queue.block("B");
  queue.pauseLimit("slot", false);
  user.abort();
  await stopped;
  await setImmediate();
  assert.equal(starts, 0, "派发前 A 退出，仅剩暂停的 B");
  queue.unblock("B");
  assert.equal((await remaining)[0].result, 1);
});

test("共享父项暂停后，新等待者才能推动已排队的子调用", { timeout: 5000 }, async t => {
  const queue = createScheduler({ cpu: 1 });
  const events: string[] = [];
  const leafStatus = Promise.withResolvers<string>();
  const runtime = createRuntime(new Map<string, Binding>([
    ["work", { version: "1", slots: ["/child"], plugin: {
      key: () => 1,
      async default(input, ctx) {
        events.push("parent");
        assert(object(input));
        queue.pause("A", "p");
        assert.partialDeepStrictEqual(ctx.setUsage({ cpu: 1 }), { ok: false, paused: true });
        return ctx.call(input.child);
      },
    } }],
    ["leaf", { version: "1", uses: { cpu: 1 }, plugin: {
      default() { events.push("leaf"); return 7; },
    } }],
  ]), [], queue, async () => {
    const leaf = queue.inspect().find(row => row.action === "leaf");
    if (leaf) leafStatus.resolve(leaf.status);
  });
  const task = { ...job("p"), input: { child: { $leaf: null } } };
  const stop = new AbortController();
  const signal = AbortSignal.any([t.signal, stop.signal]);
  const first = runtime.run([task], "A", signal);
  const pending = [first];
  try {
    assert.equal(await Promise.race([first, leafStatus.promise]), "paused");
    assert.deepEqual(events, ["parent"]);
    assert.equal(queue.usage().cpu, 0);
    pending.push(runtime.run([task], "B", signal));
    const results = await Promise.all(pending);
    assert.deepEqual(results.map(rows => rows[0].result), [7, 7]);
    assert.deepEqual(events, ["parent", "leaf"]);
    assert.equal(queue.usage().cpu, 0);
  } finally {
    stop.abort();
    await Promise.allSettled(pending);
    await runtime.drain();
  }
});

test("排队取消当刻的快照重开后不再派发", { timeout: 5000 }, async () => {
  const queue = createScheduler({ slot: 1 });
  queue.pauseLimit("slot", true);
  const registry = new Map<string, Binding>([["work", {
    version: "1", uses: { slot: 1 }, plugin: { default: () => ++starts },
  }]]);
  let starts = 0;
  const queued = Promise.withResolvers<void>();
  const runtime = createRuntime(registry, [], queue, async () => queued.resolve());
  const user = new AbortController();
  const stopped = assert.rejects(runtime.run([job("queued")], "A", user.signal), { name: "AbortError" });
  await Promise.race([queued.promise, stopped]);
  user.abort();
  const replay = restore(JSON.stringify({ queue: queue.snapshot(), calls: runtime.snapshot() }));
  await stopped;
  replay.scheduler.pauseLimit("slot", false);
  await assert.rejects(replay.runtime.run([job("queued")], "A", undefined, {}, registry), /已取消/);
  assert.equal(starts, 0, "已取消项不应执行");
});

async function interruptRequest() {
  const queue = createScheduler({ gpu: 1, memory: 8 });
  queue.pauseLimit("memory", true);
  const options = { id: "claim", timeoutMs: 60_000 };
  const registered = Promise.withResolvers<void>();
  const reconnected = Promise.withResolvers<void>();
  const schedule = { resources: { preview: { gpu: 1, memory: 8 } }, map: { gpu: "preview" } };
  const started: string[] = [];
  const registry = new Map<string, Binding>([["work", { version: "1", plugin: {
    async default(_, ctx) {
      started.push("claim");
      await ctx.save("claim");
      const request = ctx.requestUsage({ gpu: 1 }, options);
      registered.resolve();
      await request;
      return null;
    },
    async resume(_, ctx) {
      const request = ctx.requestUsage({ gpu: 1 }, { ...options, timeoutMs: 120_000 });
      reconnected.resolve();
      await request;
      return ctx.cancelUsage("claim");
    },
  } }]]);
  const first = createRuntime(registry, [], queue);
  const stop = new AbortController();
  const interrupted = assert.rejects(first.run([job("job")], "A", stop.signal, schedule), /取消/);
  await Promise.race([registered.promise, interrupted]);
  stop.abort("shutdown");
  await interrupted;
  await first.drain();
  const saved = queue.snapshot();
  assert(saved.deadlines.claim > 0);
  assert.equal(queue.inspect()[0].request?.status, "paused");
  return { saved, calls: first.snapshot(), registry, schedule, started, reconnected: reconnected.promise };
}

test("停机期间已到期的调额申请重启后立即撤销", { timeout: 5000 }, async () => {
  const { saved, calls, registry, schedule } = await interruptRequest();
  const expired = createScheduler({}, { ...saved, deadlines: { claim: 1 } });
  assert.equal(expired.inspect()[0].request?.status, "cancelled", "恢复时已过期的申请立即撤销");
  const late = createRuntime(registry, calls, expired);
  expired.pauseLimit("memory", false);
  await assert.rejects(late.run([job("job")], "A", undefined, schedule), { code: "cancelled" });
  assert.equal(expired.usageRequests()[0]?.status, "cancelled", "停机不重置截止时间");
});

test("调额沿用原截止时间；获配通知丢失后重开不再扣账或发单", { timeout: 5000 }, async () => {
  const { saved, calls, registry, schedule, started, reconnected } = await interruptRequest();
  const resumed = createScheduler({}, saved);
  let receipt = "";
  const runtime = createRuntime(registry, calls, resumed, async () => {
    if (!receipt && resumed.usage().gpu) receipt = JSON.stringify({ queue: resumed.snapshot(), calls: runtime.snapshot() });
  });
  const work = runtime.run([job("job")], "A", undefined, schedule);
  await Promise.race([reconnected, work]);
  assert.equal(resumed.inspect()[0].request?.deadline, saved.deadlines.claim);
  resumed.pauseLimit("memory", false);
  assert.equal((await work)[0].result, "granted");
  // 获配已保存、通知未送达。降额后的同号接续只认旧票，不重新申请或重复归还。
  const replay = restore(receipt);
  assert.deepEqual(replay.scheduler.usage(), { gpu: 1, memory: 8 });
  replay.scheduler.setLimit("gpu", 0);
  const grants = () => replay.scheduler.usageRequests().map(r => [r.requestId, r.status]);
  assert.deepEqual(grants(), [["claim", "granted"]]);
  const row = await replay.runtime.run([job("job")], "A", undefined, schedule, registry);
  assert.equal(row[0].result, "granted");
  assert.deepEqual(grants(), [["claim", "granted"]]);
  assert.deepEqual(replay.scheduler.usage(), { gpu: 0, memory: 0 });
  assert.deepEqual(started, ["claim"]);
});

async function cancelRunning(saved: boolean) {
  const entered = Promise.withResolvers<void>();
  const notified = Promise.withResolvers<void>();
  const cancellations: Json[] = [];
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const registry = new Map<string, Binding>([["work", { version: "1", uses: { slot: 1 }, plugin: {
    key: input => input,
    async default(input, ctx) {
      events.push("开始");
      if (events.length > 1) return input;
      if (saved) await ctx.save("17");
      entered.resolve();
      await once(ctx.signal, "abort");
      if (!saved) notified.resolve();
      await release.promise;
      events.push("退出");
      return input;
    },
    cancel(progress) { cancellations.push(progress); notified.resolve(); },
  } }]]);
  const queue = createScheduler({ slot: 2 });
  const runtime = createRuntime(registry, [], queue);
  const user = new AbortController();
  const tasks = [job("same")];
  const stopped = assert.rejects(runtime.run(tasks, "A", user.signal), { name: "AbortError" });
  await Promise.race([entered.promise, stopped]);
  user.abort();
  await notified.promise;
  await assert.rejects(runtime.run(tasks, "B"), /核对/);
  assert.equal(queue.usage().slot, 1);
  const replay = restore(JSON.stringify({ queue: queue.snapshot(), calls: runtime.snapshot() }));
  assert.equal(replay.scheduler.usage().slot, 1);
  await assert.rejects(replay.runtime.run(tasks, "C", undefined, {}, registry), /核对/);
  assert.deepEqual(events, ["开始"]);
  release.resolve();
  await stopped;
  assert.deepEqual(cancellations, saved ? ["17"] : [], "仅按已保存的外部身份取消一次");
  assert.equal(runtime.status("A", "same"), "cancelled");
  assert.equal(queue.usage().slot, 0);
  await runtime.run(tasks, "D");
  assert.deepEqual(events, ["开始", "退出", "开始"]);
}

test("无接续身份时取消，收尾和恢复期间仍持有占用", { timeout: 5000 }, () => cancelRunning(false));
test("外部取消先返回，凭原单只撤销一次，收尾结束才归还占用", { timeout: 5000 }, () => cancelRunning(true));

// 临时组合退出后两项仍被借用，后结算的子项还会在组合的独立批次中登记新位置。
test("组合退出后仍借用多个子项，最后的嵌套调用结算后才可清理", { timeout: 5000 }, async t => {
  const a = Promise.withResolvers<number>();
  const b = Promise.withResolvers<void>();
  const jobs = [job("A"), { ...job("B"), input: { child: { $leaf: null } } }];
  const bindings = new Map<string, Binding>();
  bindings.set("group", { version: "1", [compose]: true, plugin: {
    default: (_, ctx) => ctx[compose]!(jobs, bindings, { limits: { cpu: 2 } }),
  } });
  bindings.set("work", { version: "1", slots: ["/child"], uses: { cpu: 1 }, plugin: {
    key: value => value,
    async default(input, ctx) {
      if (!object(input)) return a.promise;
      await b.promise;
      return ctx.call(input.child);
    },
  } });
  bindings.set("leaf", { version: "1", plugin: { default: () => 2 } });
  const queue = createScheduler({ cpu: 2 });
  const runtime = createRuntime(bindings, [], queue);
  const stop = new AbortController();
  const first = runtime.call("group", null, stop.signal, bindings);
  while (queue.usage().cpu !== 2) await setImmediate(undefined, { signal: t.signal });
  const [one, two] = jobs.map(item => runtime.run([item], "peer"));
  while (jobs.some(item => runtime.status("peer", item.id) !== "running")) await setImmediate(undefined, { signal: t.signal });
  stop.abort();
  await assert.rejects(first, /取消/);
  a.resolve(1);
  assert.equal((await one)[0].result, 1);
  assert(runtime.snapshot().some(row => row.action === "group"), "不能提前拆除原组");
  b.resolve();
  assert.equal((await two)[0].result, 2);
  const restored = createRuntime(bindings, runtime.snapshot(), createScheduler({}, queue.snapshot()));
  assert.equal(restored.status("peer", "B"), "done");
  runtime.cleanup("peer");
  assert.deepEqual(runtime.snapshot(), []);
  assert.deepEqual(queue.inspect(), []);
});

test("关键保存失败停止派发，恢复时无私有接续身份不得重发或释放占用", { timeout: 5000 }, async () => {
  const sent: Json[] = [];
  let refusedSave = false;
  const registry = new Map<string, Binding>([["work", { version: "1", uses: { slot: 1 }, plugin: {
    async default(input, ctx) {
      sent.push(input);
      ctx.report(1);
      if (input === "save") await ctx.save({ upstreamId: "42" });
      return input;
    },
    resume() { throw new Error("不能以普通进度续查"); },
  } }]]);
  const queue = createScheduler({ slot: 1 });
  let intent = "";
  const runtime = createRuntime(registry, [], queue, async () => {
    const calls = runtime.snapshot();
    if (Array.isArray(calls) && calls.some(call =>
      object(call) && object(call.progress) && call.progress.upstreamId === "42")) {
      refusedSave = true;
      throw new Error("模拟写入失败");
    }
    if (queue.usage().slot) intent = JSON.stringify({ queue: queue.snapshot(), calls });
  });
  await assert.rejects(runtime.run([job("save"), job("waiting")], "A"), /保存失败/);
  await runtime.drain();
  await assert.rejects(runtime.run([job("next")], "B"), /保存失败/);
  assert.equal(queue.usage().slot, 1);
  assert(refusedSave, "必须在保存上游身份时命中故障");
  const recovered = restore(intent);
  await assert.rejects(recovered.runtime.run([job("save")], "A", undefined, {}, registry), /核对/);
  assert.equal(recovered.scheduler.usage().slot, 1);
  assert.deepEqual(sent, ["save"]);
});
