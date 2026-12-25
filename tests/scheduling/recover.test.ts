import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { asJson } from "../../packages/runtime/core/bindings.ts";
import { compose, object, type Admission, type Binding, type Json, type Task } from "../../packages/runtime/core/model.ts";
import { createRuntime } from "../../packages/runtime/core/runtime.ts";
import { createScheduler } from "../../packages/runtime/scheduling/scheduler.ts";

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

test("重启凭原单续查且保留队序；不同版本不共享，最后引用清理后可再发", { timeout: 5000 }, async () => {
  const events: string[] = [];
  const reported = Promise.withResolvers<void>();
  const registry = new Map<string, Binding>([["work", {
    version: "1", uses: { submit: 1, remote: 1 },
    plugin: {
      key: input => input,
      async default(input, ctx) {
        events.push("发:" + input);
        if (input !== "A") return input;
        assert(ctx.setUsage({ remote: 1 }).ok);
        await ctx.save({ upstreamId: "17" });
        ctx.report(50);
        ctx.report(60);
        reported.resolve();
        await once(ctx.signal, "abort");
        ctx.signal.throwIfAborted();
      },
      resume(progress, ctx) {
        events.push("查:" + ctx.input);
        assert.deepEqual(progress, { upstreamId: "17" });
        return ctx.input;
      },
      cancel() { events.push("取消"); },
    },
  }]]);
  const queue = createScheduler({ submit: 1, remote: 3 });
  queue.setLimit("remote", 1);
  let saved = "";
  const first = createRuntime(registry, [], queue, async () => {
    saved = JSON.stringify({ queue: queue.snapshot(), calls: first.snapshot() });
  });
  const close = new AbortController();
  const stopped = assert.rejects(first.run(["A", "B", "C"].map(job), "old", close.signal), /取消/);
  await Promise.race([reported.promise, stopped]);
  assert.deepEqual(queue.usage(), { submit: 0, remote: 1 });
  assert.deepEqual(Object.fromEntries(queue.inspect().map(row => [row.id, row.status])), {
    A: "running", B: "pending", C: "pending",
  });
  close.abort("shutdown");
  await stopped;
  await first.drain();
  assert.deepEqual(events, ["发:A"]);

  const { scheduler, runtime } = restore(saved);
  assert.deepEqual(scheduler.usage(), { submit: 0, remote: 1 });
  assert(scheduler.inspect().find(row => row.id === "B")?.reasons.some(r => r.name === "remote" && r.limit === 1));
  // 逆序接回队列，并让两个等待者同时索取在途项。
  const run = (id: string, batch = "old") => runtime.run([job(id)], batch, undefined, {}, registry);
  await Promise.all([run("C"), run("B"), run("A"), run("A")]);
  assert.deepEqual(events, ["发:A", "查:A", "发:B", "发:C"]);
  assert.deepEqual(scheduler.usage(), { submit: 0, remote: 0 });
  const newer = new Map([["work", { version: "2", plugin: { key: (x: Json) => x, default: () => "v2" } }]]);
  assert.equal((await runtime.run([job("A")], "v2", undefined, {}, newer))[0].result, "v2");
  assert.equal((await run("A", "alias"))[0].result, "A");
  assert.throws(() => runtime.cleanup("old"), /引用/);
  runtime.cleanup("alias");
  runtime.cleanup("old");
  scheduler.disposeBatch("old");
  assert(!scheduler.inspect().some(row => row.batchId === "old"));
  await run("B", "again");
  assert.deepEqual(events, ["发:A", "查:A", "发:B", "发:C", "发:B"]);
});

test("整批暂停限制动态申请和未来项，恢复后仍保留单项暂停", { timeout: 5000 }, async () => {
  const queue = createScheduler({ slot: 1 });
  const events: string[] = [];
  const running = Promise.withResolvers<void>();
  const request = Promise.withResolvers<void>();
  const runtime = createRuntime(new Map<string, Binding>([["work", { version: "1", plugin: {
    async default(input, ctx) {
      if (input === "first") {
        running.resolve();
        await request.promise;
      }
      while (!ctx.setUsage({ slot: 1 }).ok) await ctx.wait();
      events.push(String(input));
      return input;
    },
  } }]]), [], queue);
  const first = runtime.run([job("first")], "A");
  await running.promise;
  queue.block("A");
  queue.block("A", "later");
  const later = runtime.run([job("later")], "A");
  request.resolve();
  await runtime.run([job("other")], "B");
  assert.deepEqual(events, ["other"]);
  queue.unblock("A");
  await first;
  assert.deepEqual(events, ["other", "first"]);
  queue.unblock("A", "later");
  await later;
  assert.deepEqual(events, ["other", "first", "later"]);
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

test("已有共享调用暂停后，新等待者能推动子调用；退出后恢复原限制", { timeout: 5000 }, async () => {
  const queue = createScheduler({ immediate: 1, nested: 1, queued: 1 });
  const entered = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const leaf = Promise.withResolvers<void>();
  const attempts: Admission[] = [];
  const events: string[] = [];
  const runtime = createRuntime(new Map<string, Binding>([
    ["work", { version: "1", slots: ["/child"], plugin: {
      key: () => 1,
      async default(input, ctx) {
        events.push("parent");
        entered.resolve();
        await proceed.promise;
        assert(object(input));
        attempts.push(ctx.setUsage({ immediate: 1 }));
        await Promise.all([ctx.call(input.child), ctx.requestUsage({ queued: 1 }, { id: "later" })]);
        events.push("grant");
        return null;
      },
    } }],
    ["leaf", { version: "1", uses: { nested: 1 }, plugin: {
      default() { events.push("leaf"); leaf.resolve(); return null; },
    } }],
  ]), [], queue);
  const task = { ...job("p"), input: { child: { $leaf: null } } };
  const owner = new AbortController();
  const stop = new AbortController();
  const first = runtime.run([task], "A", owner.signal);
  let peer: Promise<void> | undefined;
  try {
    await entered.promise;
    // 当前有需求时，工作误存为独立发起也能得到相同许可；恢复必须拒绝这种快照。
    const running = queue.snapshot();
    const work = running.relations.add.find(row => row.id === running.entries[0].key);
    assert(work?.onDemand);
    assert.equal(createScheduler({}, running).isPaused("A", "p"), false);
    delete work.onDemand;
    assert.throws(() => createScheduler({}, running), /调度快照工作/);

    queue.pause("A", "p");
    const paused = queue.snapshot();
    assert(createScheduler({}, paused).isPaused("A", "p"));
    paused.relations.holds[0].source = "unknown";
    assert.throws(() => createScheduler({}, paused), /调度快照限制/);
    proceed.resolve();
    const signal = AbortSignal.timeout(3000);
    while (queue.admissionQueue().entries.length < 2) await setImmediate(undefined, { signal });
    assert.partialDeepStrictEqual(attempts, [{ ok: false, paused: true }]);
    assert.deepEqual(events, ["parent"]);
    assert.deepEqual(queue.usage(), { immediate: 0, nested: 0, queued: 0 });
    assert.deepEqual(queue.admissionQueue().entries.map(row => row.status), ["paused", "paused"]);
    queue.pauseLimit("queued", true);
    peer = assert.rejects(runtime.run([task], "B", stop.signal), /取消/);
    await leaf.promise;
    assert.deepEqual(events, ["parent", "leaf"], "B 后加入也能支持已有子调用");
    stop.abort();
    await peer;
    queue.pauseLimit("queued", false);
    assert.equal(queue.usageRequests()[0].status, "paused", "B 退出后只剩暂停中的 A");
    queue.resume("A", "p");
    await first;
    assert.deepEqual(events, ["parent", "leaf", "grant"]);
  } finally {
    proceed.resolve();
    stop.abort();
    owner.abort();
    await Promise.allSettled([first, peer]);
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

test("到达截止时刻先撤销申请，降额和旧修订控制不能覆盖撤销结果", { timeout: 5000 }, async t => {
  const { saved } = await interruptRequest();
  t.mock.timers.enable({ apis: ["Date"], now: saved.deadlines.claim - 1 });
  const delayed = createScheduler({}, saved);
  const controlled = createScheduler({}, saved);
  assert.equal(delayed.inspect()[0].request?.status, "paused");
  const { revision } = controlled.admissionQueue();
  t.mock.timers.tick(1);
  delayed.setLimit("memory", 0);
  assert.equal(delayed.inspect()[0].request?.status, "cancelled", "截止时刻先撤销，降额不能改判超限");

  // 独立副本中，control 自己兑现超时。按兑现前的修订不得新增暂停来源。
  const targets = [{ batchId: "A", id: "job" }];
  assert.throws(() => controlled.control(targets, { revision }), /修订/);
  assert.equal(controlled.usageRequests()[0].status, "cancelled");
  assert.equal(controlled.isPaused("A", "job"), false);
  controlled.control(targets, { revision: controlled.revision });
  assert(controlled.isPaused("A", "job"));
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
