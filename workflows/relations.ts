// 子仓根目录：node workflows/relations.ts。只打开临时目录里的进程内宿主。
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { executeBatch } from "../src/entrypoints.ts";
import { idleGuard, openHost } from "../src/host.ts";
import { object, type Json, type Plugin, type Registry } from "../src/model.ts";
import { expandRequest } from "../src/request.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-relations-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
async function configFor(name: string) {
  const path = file(name + ".json");
  await writeFile(path, JSON.stringify({
    state: name + ".state", log: name + ".events",
    init: { limits: { cpu: 3, gpu: 1 }, plugins: {
      job: { module: "./job.mjs", uses: { cpu: 1 } },
      pair: { module: "./job.mjs", uses: { cpu: 2 } },
      shared: { module: "./keyed.mjs", slots: ["/from"], uses: { cpu: 1 } },
      read: { module: "./job.mjs", readOnly: true },
      keyed: { module: "./keyed.mjs", slots: ["/from"] },
    } },
  }));
  return path;
}

// 宿主按修订加载入口。通过同一个本地模块共享探针，避免轮询回执推动派发。
await writeFile(file("probe.mjs"), "export const job = {}, keys = [];");
await writeFile(file("job.mjs"), `
  import { job } from "./probe.mjs";
  export default job.default;
  export const { resume, cancel } = job;
`);
await writeFile(file("keyed.mjs"), `
  import { keys } from "./probe.mjs";
  export { default, resume } from "./job.mjs";
  export const key = (input, ctx) => { keys.push(input.id); return ctx.get(input.from); };
`);
const { job, keys }: { job: Plugin; keys: string[] } = await import(pathToFileURL(file("probe.mjs")).href);
const starts: string[] = [];
const failures: string[] = [];
const entered = new Map<string, PromiseWithResolvers<void>>();
const gates = new Map<string, PromiseWithResolvers<void | "fail">>();
function hold(name: string) {
  const gate = Promise.withResolvers<void | "fail">();
  gates.set(name, gate);
  return gate.resolve;
}
function signal(name: string) {
  let event = entered.get(name);
  if (!event) entered.set(name, event = Promise.withResolvers<void>());
  return event;
}
async function step(name: string) {
  starts.push(name);
  signal(name).resolve();
  return gates.get(name)?.promise;
}
async function waitFor(...names: string[]) {
  const timeout = Promise.withResolvers<never>();
  using timer = setTimeout(() => timeout.reject(new Error("等待 " + names + " 超时，已启动：" + starts)), 5000);
  await Promise.race([Promise.all(names.map(name => signal(name).promise)), timeout.promise]);
}
function reset() {
  keys.length = 0;
  starts.length = 0;
  failures.length = 0;
  entered.clear();
  gates.clear();
}

job.default = async (input, ctx) => {
  if (!object(input) || typeof input.id !== "string") throw new Error("需要项名");
  const { id } = input;
  if (id === "remote" || id === "stop") await ctx.save("ticket-" + id);
  if (await step(id) === "fail") {
    failures.push(id);
    ctx.fail("模拟推理失败");
  }
  if (id === "remote") throw new Error("已受理，回包中断");
  if (id === "work") {
    const first = ctx.setUsage({ gpu: 1 });
    if (first.ok || !first.paused) ctx.fail("首次申请应遇到 GPU 暂停");
    const ready = ctx.wait();
    signal("waiting").resolve();
    await ready;
    if (!ctx.setUsage({ gpu: 1 }).ok) ctx.fail("恢复 GPU 后重试仍未获配");
  }
  if (id === "stop") {
    if (!ctx.signal.aborted) await once(ctx.signal, "abort");
    ctx.signal.throwIfAborted();
  }
  return input;
};
job.resume = async ticket => {
  await step("resume:" + ticket);
  return "confirmed:" + ticket;
};
job.cancel = async ticket => {
  if (await step("cancel:" + ticket) === "fail") {
    failures.push("cancel:" + ticket);
    throw new Error("未收到取消确认");
  }
};

type Host = Awaited<ReturnType<typeof openHost>>;
type View = Awaited<ReturnType<Host["query"]>>;
function settled(view: View) {
  return view.items.every(item => ["done", "failed", "cancelled"].includes(item.status));
}
function statuses(view: View) {
  return Object.fromEntries(view.items.map(item => [item.id, item.status]));
}

// 先订阅再读取，提交或结算早于订阅也不会漏掉。超时只限制等待，不参与派发顺序。
async function receipt(host: Host, id: string, ready: (view: View) => boolean = v => v.status === "done") {
  let changed = Promise.withResolvers<void>();
  const unsubscribe = host.subscribe(() => changed.resolve());
  const timeout = Promise.withResolvers<never>();
  let last: View | undefined;
  using timer = setTimeout(() => timeout.reject(new Error(id + " 回执超时：" + JSON.stringify(last))), 5000);
  try {
    for (;;) {
      last = await Promise.race([host.query(id), timeout.promise]);
      if (ready(last)) return last;
      if (settled(last)) {
        assert.fail(id + " 已结束，未达到预期状态：" + JSON.stringify(statuses(last)));
      }
      await Promise.race([changed.promise, timeout.promise]);
      changed = Promise.withResolvers<void>();
    }
  } finally {
    unsubscribe();
  }
}

type Restart = () => Promise<Host>;
type Idle = ReturnType<typeof idleGuard>;

// 每个节点独占状态文件。探针由临时插件共享，顶层逐项 await，失败也要释放闸门再关宿主。
async function withHost(name: string, check: (host: Host, restart: Restart, idle: Idle) => Promise<void>) {
  reset();
  const config = await configFor(name);
  const idle = idleGuard(60_000, () => assert.fail("验收期间意外闲退"));
  let host = await openHost(config, undefined, idle);
  idle.block("startup", false);
  async function restart() {
    await host.close();
    host = await openHost(config);
    return host;
  }
  try {
    await check(host, restart, idle);
  } finally {
    for (const gate of gates.values()) gate.resolve();
    await host.close();
  }
}

const tasks = (...ids: string[]) => ids.map(id => ({ id, run: { $job: { id } } }));
const registry: Registry = new Map([["job", { version: "1", plugin: job }]]);
function preview(raw: Json) {
  return executeBatch({ registry, request: expandRequest(raw, registry) }, true);
}

async function admission(host: Host) {
  const pair = tasks("after", "before");
  const valid = { tasks: pair, schedule: { relations: { after: { observes: ["before"] } } } };
  const after = (await preview(valid)).find(task => task.id === "after");
  assert.deepEqual(after?.observes, ["before"]);
  await assert.rejects(executeBatch({ registry, request: expandRequest(valid, registry) }), /托管/);
  const cycle = { after: { observes: ["before"] }, before: { dependsOn: ["after"] } };
  const invalid: [Json, RegExp][] = [
    [{ after: { dependsOn: "before" } }, /dependsOn/],
    [{ missing: { dependsOn: ["before"] } }, /missing/],
    [{ after: { observes: ["absent"] } }, /absent/],
    [{ after: { dependsOn: ["after"] } }, /自身|自己|自引用/],
    [{ after: { observes: ["before", "before"] } }, /重复/],
    [{ after: { dependsOn: ["before"], observes: ["before"] } }, /冲突|同时|重复/],
    [cycle, /环/],
  ];
  for (const [relations, message] of invalid) {
    assert.throws(() => expandRequest({ tasks: pair, schedule: { relations } }, registry), message);
  }
  // 两个入口共用展开校验。用混合环核对接管错误映射和无副作用，随后用原号提交合法请求。
  await assert.rejects(host.submit("pair", { tasks: pair, schedule: { relations: cycle } }), {
    statusCode: 400, message: /环/,
  });
  assert.equal((await host.list(0, 1)).total, 0);
  assert.deepEqual(starts, []);
  await host.submit("pair", valid);
  await receipt(host, "pair");
  assert.deepEqual(starts, ["before", "after"]);
}

// 逆序声明。x-only 和 record 分别证明 X、A1 已结算，独立分支无须等待 Y、A2。
const relations = {
  audit: { observes: ["b1", "cleanup"] },
  b1: { dependsOn: ["load-x", "load-z"] },
  "load-z": { dependsOn: ["a1", "a2", "cleanup"] },
  cleanup: { dependsOn: ["load-y"], observes: ["a1", "a2"] },
  record: { observes: ["a1"] },
  a1: { dependsOn: ["load-x", "load-y"] },
  a2: { dependsOn: ["load-x", "load-y"] },
  "x-only": { dependsOn: ["load-x"] },
};
const ids = [...Object.keys(relations), "load-x", "load-y"];

function blocked(view: View, id: string, by: string) {
  const item = view.items.find(item => item.id === id);
  assert(item?.status === "failed" && "error" in item && item.error.includes(by), JSON.stringify(item));
}

async function switchModels(host: Host, kind: "tasks" | "rerun") {
  reset();
  const releaseY = hold("load-y");
  const finishA1 = hold("a1");
  const finishA2 = hold("a2");
  const finishCleanup = hold("cleanup");
  const failed = kind === "tasks";
  const batch = failed
    ? await host.submit("tasks", { tasks: tasks(...ids), schedule: { relations } })
    : await host.control("tasks", "rerun");
  if (kind === "rerun") assert.notEqual(batch.id, "tasks");
  else assert.equal(batch.id, kind);

  // 从接管到最后的 audit 全程不查询、不控制宿主。两个推理都进入插件才能解开第一个。
  await waitFor("load-y", "x-only");
  assert.deepEqual(starts.toSorted(), ["load-x", "load-y", "x-only"]);
  releaseY();
  await waitFor("a1", "a2");
  finishA1(failed ? "fail" : undefined);
  await waitFor("record");
  assert(!starts.includes("cleanup"), "A2 仍运行，不能清理");
  finishA2();
  await waitFor("cleanup");
  assert(!starts.includes("load-z"), "清理尚未完成");
  assert(!starts.includes("audit"), "即使 b1 已阻断，观察者仍需等清理完成");
  finishCleanup();
  await waitFor("audit");

  const view = await receipt(host, batch.id, settled);
  assert.equal(view.status, failed ? "failed" : "done");
  assert.deepEqual(failures, failed ? ["a1"] : [], "原批须命中指定故障，重跑应恢复成功");
  const ran = failed ? ["load-x", "load-y", "x-only", "a1", "a2", "record", "cleanup", "audit"] : ids;
  assert.deepEqual(starts.toSorted(), ran.toSorted(), "每个获准动作只执行一次");
  if (failed) {
    blocked(view, "load-z", "a1");
    blocked(view, "b1", "load-z");
  } else {
    assert(starts.indexOf("load-z") < starts.indexOf("b1"), "先换模再推理");
    assert(starts.indexOf("b1") < starts.indexOf("audit"), "观察者不能抢先执行");
  }
  const items = new Map(view.items.map(item => [item.id, item]));
  for (const id of ran) {
    const item = items.get(id);
    if (failed && id === "a1") assert.equal(item?.status, "failed");
    else {
      assert(item?.status === "done" && "result" in item, id);
      assert.deepEqual(item.result, { id }, id + " 应只收到声明的输入");
    }
  }
  return view;
}

async function rerunOne(host: Host) {
  reset();
  await assert.rejects(host.control("tasks", "rerun", "cleanup"), {
    statusCode: 409, message: /(?=.*load-y)(?=.*a1)(?=.*a2)/,
  });
  await assert.rejects(host.control("tasks", "rerun", "record"), { statusCode: 409, message: /a1/ });
  const single = await host.control("tasks", "rerun", "load-y");
  assert.notEqual(single.id, "tasks");
  const view = await receipt(host, single.id);
  assert.deepEqual(view.items.map(i => i.id), ["load-y"]);
  assert.deepEqual(starts, ["load-y"]);
}

function fanout(root: string, run: Json = { $job: { id: root } }) {
  return {
    tasks: [...tasks("must", "watch"), { id: root, run }],
    schedule: { relations: { must: { dependsOn: [root] }, watch: { observes: [root] } } },
  };
}

async function cancel(host: Host, mode: "one" | "all" | "unknown") {
  const confirm = hold("cancel:ticket-stop");
  await host.submit(mode, fanout("stop"));
  await waitFor("stop");
  await host.control(mode, "stop", mode === "all" ? undefined : "stop");
  await waitFor("cancel:ticket-stop");
  if (mode !== "all") {
    const pending = statuses(await host.query(mode));
    assert.equal(pending.must, "queued");
    assert.equal(pending.watch, "queued");
  }
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
  confirm(mode === "unknown" ? "fail" : undefined);
  if (mode === "unknown") {
    const pending = await receipt(host, mode, v => v.status === "unconfirmed");
    assert.deepEqual(failures, ["cancel:ticket-stop"]);
    assert.deepEqual(statuses(pending), { must: "queued", watch: "queued", stop: "unconfirmed" });
    assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
  } else if (mode === "all") {
    const view = await receipt(host, mode, settled);
    assert.equal(view.status, "cancelled");
    assert.deepEqual(statuses(view), { must: "cancelled", watch: "cancelled", stop: "cancelled" });
    assert.deepEqual(starts, ["stop", "cancel:ticket-stop"], "整批取消不能启动观察者");
  } else {
    await waitFor("watch");
    const view = await receipt(host, mode, settled);
    blocked(view, "must", "stop");
    assert.equal(view.status, "failed");
    assert.deepEqual(statuses(view), { must: "failed", watch: "done", stop: "cancelled" });
    assert.deepEqual(starts, ["stop", "cancel:ticket-stop", "watch"]);
  }
}

async function stopWaiting(host: Host) {
  const release = hold("first");
  await host.submit("waiting", {
    tasks: tasks("first", "middle", "must", "watch"),
    schedule: { relations: {
      middle: { dependsOn: ["first"] },
      must: { dependsOn: ["first", "middle"] },
      watch: { observes: ["must"] },
    } },
  });
  await waitFor("first");
  await host.control("waiting", "stop", "middle");
  // first 尚未结束；确认取消 middle 就应阻断 must，观察者无需等 first。
  await waitFor("watch");
  release();
  const view = await receipt(host, "waiting", settled);
  blocked(view, "must", "middle");
  assert.deepEqual(statuses(view), { first: "done", middle: "cancelled", must: "failed", watch: "done" });
  assert.deepEqual(starts, ["first", "watch"], "停止待发项后，前置成功也不能重新派发它");
}

async function pause(host: Host, idle: Idle) {
  const release = hold("prepare");
  await host.submit("pause", {
    tasks: tasks("watch", "work", "prepare"),
    schedule: { relations: { watch: { observes: ["work"] }, work: { dependsOn: ["prepare"] } } },
  });
  await waitFor("prepare");
  await host.control("pause", "pause", "work");
  await host.control("pause", "pause");
  release();
  const paused = await receipt(host, "pause", v => statuses(v).prepare === "done");
  assert.deepEqual(statuses(paused), { watch: "paused", work: "paused", prepare: "done" });
  const resumed = await host.control("pause", "resume");
  assert.equal(resumed.status, "paused");
  assert.deepEqual(statuses(resumed), { watch: "queued", work: "paused", prepare: "done" });
  assert.deepEqual(starts, ["prepare"]);
  assert(idle.inspect().blockers.length, "仅余暂停的待发项及其观察者时不能闲退");
  // 只暂停动态申请的池，观察者仍有 CPU 可用，不能靠资源竞争掩盖提前派发。
  await host.manage("pause-limit", { name: "gpu" });
  await host.control("pause", "resume", "work");
  await waitFor("waiting");
  assert.deepEqual(statuses(await host.query("pause")), { watch: "queued", work: "running", prepare: "done" });
  await host.manage("resume-limit", { name: "gpu" });
  await waitFor("watch");
  await receipt(host, "pause");
  assert.deepEqual(starts, ["prepare", "work", "watch"]);
  assert.deepEqual(idle.inspect().blockers, []);
}

async function closeAtSettlement(host: Host, restart: Restart) {
  // 第一个结算已保存、后继还未派发。通知回调内立即关停，把关闭结果传回测试体。
  const unsubscribe = host.subscribe(({ kind }) => {
    if (kind === "settle") signal("closed").resolve(host.close());
  });
  try {
    await host.submit("between", {
      tasks: tasks("after", "before"),
      schedule: { relations: { after: { dependsOn: ["before"] } } },
    });
    await waitFor("closed");
  } finally {
    unsubscribe();
  }
  assert.deepEqual(starts, ["before"]);
  host = await restart();
  await waitFor("after");
  await receipt(host, "between");
  assert.deepEqual(starts, ["before", "after"]);
}

async function variants(host: Host) {
  // 关系引用变体名，故意让它和插件收到的 id 不同。
  const request = {
    run: { $job: {} },
    variants: { next: { id: "must" }, clean: { id: "watch" }, work: { id: "compute" }, init: { id: "prepare" } },
    schedule: { relations: {
      next: { dependsOn: ["work"] }, clean: { dependsOn: ["init"], observes: ["work"] },
    } },
  };
  const cleanup = (await preview(request)).find(row => row.id === "clean");
  assert.deepEqual(cleanup?.dependsOn, ["init"]);
  assert.deepEqual(cleanup?.observes, ["work"]);
  const finish = hold("compute");
  await host.submit("variants", request);
  await waitFor("compute", "prepare");
  assert.deepEqual(starts.toSorted(), ["compute", "prepare"], "变体尚未结算，不能执行后继");
  finish("fail");
  await waitFor("watch");
  const view = await receipt(host, "variants", settled);
  assert.equal(view.status, "failed");
  assert.deepEqual(failures, ["compute"]);
  blocked(view, "next", "work");
  assert.deepEqual(statuses(view), { init: "done", work: "failed", clean: "done", next: "failed" });
  assert.deepEqual(starts.toSorted(), ["compute", "prepare", "watch"]);
}

await test("非法关系在展开时拒绝，接管不占号，本地执行不绕过关系", () => withHost("admission", admission));
await test("无人轮询时失败逐级阻断、清理等齐；整批和单项重跑保留原单", () => withHost("models", async host => {
  const original = await switchModels(host, "tasks");
  await switchModels(host, "rerun");
  await rerunOne(host);
  const saved = await host.query("tasks");
  assert.deepEqual(statuses(saved), statuses(original));
  blocked(saved, "load-z", "a1");
}));
await test("按变体名预览并派发，失败后仍清理", () => withHost("variants", variants));
await test("整批恢复保留单项暂停，观察者等待额度重试成功", () =>
  withHost("pause", (host, _, idle) => pause(host, idle)));
await test("单项取消等确认，阻断依赖并放行观察者", () => withHost("one", host => cancel(host, "one")));
await test("取消未确认时两类后继仍须等待", () => withHost("unknown", host => cancel(host, "unknown")));
await test("停止尚在等前置的项，立即推进后继且不再补发", () => withHost("waiting", stopWaiting));
await test("整批取消不启动观察者，重启后仍全部取消", () => withHost("all", async (host, restart) => {
  await cancel(host, "all");
  const restored = await restart();
  assert.deepEqual(statuses(await restored.query("all")), { must: "cancelled", watch: "cancelled", stop: "cancelled" });
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
}));
await test("结算和派发之间重启，无轮询继续且不重发前置", () => withHost("between", closeAtSettlement));

// 求键的只读子项没有共享键，重启只能靠原位置接续。跨批则只提交同键根项。
async function recover(host: Host, restart: Restart, mode: "restart" | "key" | "shared") {
  const parent = { id: "parent", from: { $read: { id: "remote" } } };
  const run: Json = mode === "key" ? { $keyed: parent }
    : mode === "shared" ? { $keyed: { id: "remote", from: "same-key" } }
    : { $job: { id: "remote" } };
  const finish = hold("resume:ticket-remote");
  await host.submit("original", fanout("source", run));
  const pending = await receipt(host, "original", v => v.status === "unconfirmed");
  assert.deepEqual(statuses(pending), { source: "unconfirmed", must: "queued", watch: "queued" });
  assert.deepEqual(starts, ["remote"]);

  if (mode === "shared") {
    await host.submit("retry", { run: { $keyed: { id: "retry", from: "same-key" } } });
  } else {
    host = await restart();
  }
  await waitFor("resume:ticket-remote");
  const waiting = statuses(await host.query("original"));
  assert(["running", "unconfirmed", "queued"].includes(waiting.source));
  assert.equal(waiting.must, "queued");
  assert.equal(waiting.watch, "queued");
  assert.deepEqual(starts, ["remote", "resume:ticket-remote"]);
  finish();

  const confirmed = "confirmed:ticket-remote";
  await waitFor("must", "watch");
  if (mode === "shared") {
    const [retry] = (await receipt(host, "retry")).items;
    assert.equal("result" in retry && retry.result, confirmed);
  }
  const done = await receipt(host, "original");
  assert.deepEqual(statuses(done), { source: "done", must: "done", watch: "done" });
  const source = done.items.find(item => item.id === "source");
  assert.deepEqual(source && "result" in source && source.result, mode === "key" ? parent : confirmed);
  assert.deepEqual(starts.slice(0, -2), mode === "key"
    ? ["remote", "resume:ticket-remote", "parent"] : ["remote", "resume:ticket-remote"]);
  assert.deepEqual(starts.slice(-2).toSorted(), ["must", "watch"]);
}

await test("根项受理未明，重启凭原票接续后放行两类后继", () =>
  withHost("restart", (host, restart) => recover(host, restart, "restart")));
await test("求键的只读子项未确认，重启续查成功后才执行父项和后继", () =>
  withHost("key", (host, restart) => recover(host, restart, "key")));
await test("另一批同键续查成功，不重启也应交付原批结果并放行后继", () =>
  withHost("shared", (host, restart) => recover(host, restart, "shared")));

await test("激活前不求键；插队批失败和嵌套受理未决并存，重开查实后无人操作也回接", () =>
  withHost("insert", async (host, restart) => {
    const request = { tasks: [
      { id: "parent", run: { $keyed: { id: "parent", from: { $read: { id: "remote" } } } } },
      ...tasks("rejected"),
    ] };
    const held = await host.submitHeld("B", request);
    host = await restart();
    assert.deepEqual(await host.submitHeld("B", request), held);
    assert.partialDeepStrictEqual(await host.manage("inspect", {}), { usage: { cpu: 0, gpu: 0 } });
    const finishOld = hold("in-flight");
    const old = await host.submit("A", {
      tasks: tasks("in-flight", "later"), schedule: { relations: { later: { observes: ["in-flight"] } } },
    });
    await waitFor("in-flight");
    const before = await host.manage("inspect", {});
    assert("queue" in before);
    assert(!before.items.some(row => row.batchId === "B"));
    assert.deepEqual(keys, [], "待激活期间及重开时不能提前求键");
    assert.deepEqual(starts, ["in-flight"]);

    const reject = hold("rejected"), interrupt = hold("remote");
    const intent = {
      batchId: "B", submissionId: held.submissionId, revision: before.queue.revision,
      pause: { batchId: "A", submissionId: old.submissionId, items: ["later"] },
    };
    await host.manage("activate", intent);
    await waitFor("remote", "rejected");
    assert.deepEqual(keys, ["parent"]);
    // 尚无根票时子调用已在途。暂停新工作，不能把接续原单也挡在暂停外。
    await host.control("B", "pause", "parent");
    interrupt();
    finishOld();
    reject("fail");
    await receipt(host, "A", v => statuses(v)["in-flight"] === "done");
    const pending = await receipt(host, "B", v => v.status === "unconfirmed");
    assert.deepEqual(statuses(pending), { parent: "unconfirmed", rejected: "failed" });
    assert.partialDeepStrictEqual(pending.activation, { pause: { status: "waiting" } });
    assert.equal((await host.control("A", "resume", "later")).status, "paused");

    const confirm = hold("resume:ticket-remote");
    host = await restart();
    await waitFor("resume:ticket-remote");
    assert(!starts.includes("later"));
    // 批次本身已经暂停；等求键结束后新登记的根票也确实暂停，再放行。
    const paused = signal("root-paused");
    const unsubscribe = host.subscribe(async () => {
      const state = await host.manage("inspect", {}).catch(paused.reject);
      if (state && "items" in state && state.items.some(row => row.action === "keyed" && row.status === "paused")) {
        paused.resolve();
      }
    });
    try {
      confirm();
      await waitFor("root-paused");
      assert(!starts.includes("parent"));
    } finally {
      unsubscribe();
    }
    await host.control("B", "resume", "parent");
    await waitFor("later");
    const settledB = await host.manage("activate", intent);
    assert.partialDeepStrictEqual(settledB, { status: "failed", activation: { pause: { status: "released" } } });
    await receipt(host, "A");
    assert.deepEqual(starts.slice(3), ["resume:ticket-remote", "parent", "later"]);
  }));

await test("旧项进入嵌套求键、获配或结算，即使使用最新修订也不能插队拦截", () =>
  withHost("stale", async host => {
    const unlock = hold("prepare"), keyed = hold("lookup"), finish = hold("existing");
    const a = await host.submit("A", {
      tasks: [...tasks("prepare"), { id: "existing", run: { $keyed: { id: "existing", from: { $read: { id: "lookup" } } } } }],
      schedule: { relations: { existing: { dependsOn: ["prepare"] } } },
    });
    const request = { tasks: tasks("later") };
    const b = await host.submitHeld("B", request);
    const intent = {
      batchId: b.id, submissionId: b.submissionId,
      pause: { batchId: a.id, submissionId: a.submissionId, items: ["existing"] },
    };
    async function stale() {
      const state = await host.manage("inspect", {});
      assert("queue" in state);
      await assert.rejects(host.manage("activate", { ...intent, revision: state.queue.revision }), { statusCode: 409 });
      assert.partialDeepStrictEqual(await host.manage("inspect", {}), { queue: state.queue });
      assert.deepEqual(await host.query("B"), b);
    }
    unlock();
    await waitFor("lookup");
    await stale();
    keyed();
    await waitFor("existing");
    await stale();
    finish();
    await receipt(host, "A");
    await stale();
    assert.deepEqual(starts, ["prepare", "lookup", "existing"]);

    await host.control("B", "stop");
    const plain = { batchId: b.id, submissionId: b.submissionId };
    await assert.rejects(host.manage("activate", plain), { statusCode: 409 });
    await host.control("B", "cleanup");
    const replacement = await host.submitHeld("B", request);
    await assert.rejects(host.manage("activate", plain), { statusCode: 409 });
    assert.deepEqual(await host.query("B"), replacement);
  }));

await test("两次插队覆盖同一旧项，最后一批结算与回接之间关闭，重启只补剩余动作", () =>
  withHost("overlap", async (host, restart) => {
    await host.manage("pause-limit", { name: "cpu" });
    const old = await host.submit("A", { tasks: tasks("old") });
    const finish = hold("C");
    for (const batchId of ["B", "C"]) {
      const { submissionId } = await host.submitHeld(batchId, { tasks: tasks(batchId) });
      const state = await host.manage("inspect", {});
      assert("queue" in state);
      await host.manage("activate", {
        batchId, submissionId, revision: state.queue.revision,
        pause: { batchId: old.id, submissionId: old.submissionId, items: ["old"] },
      });
    }
    await host.manage("resume-limit", { name: "cpu" });
    await waitFor("C");
    await receipt(host, "B");
    assert.partialDeepStrictEqual(await host.query("A"), { status: "paused", items: [{ pausedBy: ["C"] }] });
    const unsubscribe = host.subscribe(({ kind }) => {
      if (kind === "settle") signal("closed").resolve(host.close());
    });
    try {
      finish();
      await waitFor("closed");
    } finally {
      unsubscribe();
    }
    assert.deepEqual(starts.toSorted(), ["B", "C"]);
    host = await restart();
    await waitFor("old");
    await receipt(host, "A");
    assert.deepEqual(starts.toSorted(), ["B", "C", "old"]);
    assert.partialDeepStrictEqual(await host.query("C"), { activation: { pause: { status: "released" } } });
  }));

// 提交时 one 已可排队，two 还没有调用。验证的不是显示位置，而是前置归还后谁先进入插件。
async function moveSuccessor(host: Host) {
  const state = await host.manage("inspect", {});
  assert("queue" in state);
  const find = (id: string) => state.queue.entries.find(row => row.ref?.batchId === "G" && row.ref.id === id)?.ref;
  const target = find("two"), before = find("one");
  assert(target && before);
  const moved = await host.manage("reorder", { revision: state.queue.revision, move: [{ target, before }] });
  assert("queue" in moved);
  assert.deepEqual(moved.queue.entries.slice(-2).map(row => row.ref?.id), ["two", "one"]);
}

await test("前置失败经阻断项传给观察者，观察者仍按调整后的位置先获配", () =>
  withHost("cascade", async host => {
    await host.manage("set-limit", { name: "cpu", value: 1 });
    await host.manage("pause-limit", { name: "cpu" });
    const fail = hold("bad");
    await host.submit("G", {
      tasks: tasks("bad", "blocked", "one", "two"),
      schedule: { relations: { blocked: { dependsOn: ["bad"] }, two: { observes: ["blocked"] } } },
    });
    await moveSuccessor(host);
    await host.manage("resume-limit", { name: "cpu" });
    fail("fail");
    const view = await receipt(host, "G", settled);
    blocked(view, "blocked", "bad");
    assert.deepEqual(starts, ["bad", "two", "one"]);
  }));

await test("两张票同轮归还，后继必须在竞争者之前拿到全部容量", () =>
  withHost("concurrent", async host => {
    await host.manage("set-limit", { name: "cpu", value: 2 });
    const a = hold("a"), b = hold("b");
    await host.submit("G", {
      tasks: [...tasks("a", "b"), ...["one", "two"].map(id => ({ id, run: { $pair: { id } } }))],
      schedule: { relations: { two: { dependsOn: ["a", "b"] } } },
    });
    await waitFor("a", "b");
    await moveSuccessor(host);
    a();
    b();
    await receipt(host, "G");
    assert.deepEqual(starts.slice(2), ["two", "one"]);
  }));

await test("重开后同键原票归还，另一批的后继按内核位置登记，不能重复启动共享项", () =>
  withHost("shared-order", async (host, restart) => {
    await host.manage("set-limit", { name: "cpu", value: 1 });
    await host.manage("pause-limit", { name: "cpu" });
    const shared = (id: string) => ({ id, run: { $shared: { id, from: "same" } } });
    await host.submit("owner", { tasks: [shared("shared-owner")] });
    await host.submit("G", {
      tasks: [shared("gate"), ...tasks("one", "two")],
      schedule: { relations: { two: { dependsOn: ["gate"] } } },
    });
    await moveSuccessor(host);
    host = await restart();
    const restored = await host.manage("inspect", {});
    assert("queue" in restored);
    assert.deepEqual(restored.queue.entries.map(row => row.ref?.id), ["shared-owner", "two", "one"]);
    await host.manage("resume-limit", { name: "cpu" });
    await receipt(host, "G");
    assert.deepEqual(starts, ["shared-owner", "two", "one"]);
  }));

await test("额度恢复刚落盘即中断：先接回的外部租约不能越过队首内部票", () =>
  withHost("lease-order", async host => {
    const config = await configFor("lease-copy");
    const lease = { id: "external", owner: "external-worker" };
    await host.manage("set-limit", { name: "cpu", value: 1 });
    await host.manage("pause-limit", { name: "cpu" });
    await host.submit("G", { tasks: tasks("first") });
    assert.partialDeepStrictEqual(await host.manage("lease", { ...lease, op: "acquire", uses: { cpu: 1 } }),
      { status: "queued" });
    const copied = signal("lease-copy");
    const unsubscribe = host.subscribe(({ kind }) => {
      if (kind !== "resume-limit") return;
      try {
        for (const suffix of [".state", ".state.journal"]) {
          cpSync(file("lease-order" + suffix), file("lease-copy" + suffix), { recursive: true });
        }
        copied.resolve();
      } catch (error) { copied.reject(error); }
    });
    try {
      await Promise.all([waitFor("lease-copy"), host.manage("resume-limit", { name: "cpu" })]);
    } finally {
      unsubscribe();
    }
    await receipt(host, "G");
    assert.deepEqual(starts, ["first"]);
    reset();
    const finish = hold("first");
    const restored = await openHost(config);
    try {
      assert.partialDeepStrictEqual(await restored.manage("lease", { ...lease, op: "query" }), { status: "queued" });
      await waitFor("first");
      finish();
      await receipt(restored, "G");
      assert.deepEqual(starts, ["first"]);
      assert.partialDeepStrictEqual(await restored.manage("lease", { ...lease, op: "release" }), { status: "released" });
    } finally {
      finish();
      await restored.close();
    }
  }));
