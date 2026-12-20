// 子仓根目录：node workflows/relations.ts。只打开临时目录里的进程内宿主。
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
      read: { module: "./job.mjs", readOnly: true },
      keyed: { module: "./keyed.mjs", slots: ["/from"] },
    } },
  }));
  return path;
}

// 宿主按修订加载入口。通过同一个本地模块共享探针，避免轮询回执推动派发。
await writeFile(file("probe.mjs"), "export const job = {};");
await writeFile(file("job.mjs"), `
  import { job } from "./probe.mjs";
  export default job.default;
  export const { resume, cancel } = job;
`);
await writeFile(file("keyed.mjs"), `
  export { default, resume } from "./job.mjs";
  export const key = (input, ctx) => ctx.get(input.from);
`);
const { job }: { job: Plugin } = await import(pathToFileURL(file("probe.mjs")).href);
const starts: string[] = [];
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
  starts.length = 0;
  entered.clear();
  gates.clear();
}

job.default = async (input, ctx) => {
  if (!object(input) || typeof input.id !== "string") throw new Error("需要项名");
  const { id } = input;
  if (id === "remote" || id === "stop") await ctx.save("ticket-" + id);
  if (await step(id) === "fail") ctx.fail("模拟推理失败");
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
job.cancel = ticket => step("cancel:" + ticket);

type Host = Awaited<ReturnType<typeof openHost>>;
type View = Awaited<ReturnType<Host["query"]>>;
function statuses(view: View) {
  return Object.fromEntries(view.items.map(item => [item.id, item.status]));
}

async function receipt(host: Host, id: string, ready: (view: View) => boolean = v => v.status === "done") {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (ready(view)) return view;
    if (Date.now() > end) assert.fail(id + " 回执超时：" + JSON.stringify(view));
    await delay(5);
  }
}

const tasks = (...ids: string[]) => ids.map(id => ({ id, run: { $job: { id } } }));
const registry: Registry = new Map([["job", { version: "1", plugin: job }]]);
async function preview(raw: Json) {
  return executeBatch({ registry, request: expandRequest(raw, registry) }, true);
}

async function admission(host: Host) {
  const pair = tasks("after", "before");
  const valid = { tasks: pair, schedule: { relations: { after: { observes: ["before"] } } } };
  await preview(valid);
  await assert.rejects(executeBatch({ registry, request: expandRequest(valid, registry) }), /托管/);
  const invalid: [Json, RegExp][] = [
    [{ missing: { dependsOn: ["before"] } }, /missing/],
    [{ after: { observes: ["absent"] } }, /absent/],
    [{ after: { dependsOn: ["after"] } }, /自身|自己|自引用/],
    [{ after: { dependsOn: ["before"], observes: ["before"] } }, /冲突|同时|重复/],
    [{ after: { observes: ["before"] }, before: { dependsOn: ["after"] } }, /环/],
  ];
  for (const [relations, message] of invalid) {
    const bad = { tasks: pair, schedule: { relations } };
    await assert.rejects(preview(bad), message);
    await assert.rejects(host.submit("invalid", bad), { statusCode: 400, message });
  }
  assert.equal((await host.list(0, 1)).total, 0);
  assert.deepEqual(starts, []);
  console.log("预览和接管拒绝非法图；本地执行不绕过关系");
}

// 逆序声明。x-only 和 after-a1 分别证明 X、A1 已结算，独立分支无须等待 Y、A2。
const relations = {
  audit: { observes: ["b1", "unload-y"] },
  b1: { dependsOn: ["load-x", "load-z"] },
  "load-z": { dependsOn: ["a1", "a2", "unload-y"] },
  "unload-y": { dependsOn: ["load-y"], observes: ["a1", "a2"] },
  "after-a1": { observes: ["a1"] },
  a1: { dependsOn: ["load-x", "load-y"] },
  a2: { dependsOn: ["load-x", "load-y"] },
  "x-only": { dependsOn: ["load-x"] },
};
const ids = [...Object.keys(relations), "load-x", "load-y"];

function blocked(view: View, id: string, by: string) {
  const item = view.items.find(item => item.id === id);
  assert(item?.status === "failed" && "error" in item && item.error.includes(by), JSON.stringify(item));
  assert(!starts.includes(id), id + " 被阻断，不能进入插件");
}

async function switchModels(host: Host, kind: "tasks" | "variants" | "rerun") {
  reset();
  const releaseY = hold("load-y");
  const finishA1 = hold("a1");
  const finishA2 = hold("a2");
  const unload = hold("unload-y");
  const schedule = { relations };
  // 两种写法使用相同输入和同一次故障。整批重跑时上游恢复成功，原批仍应保留失败结果。
  const failed = kind !== "rerun";
  const request: Json = kind === "variants"
    ? { run: { $job: {} }, variants: Object.fromEntries(ids.map(id => [id, { id }])), schedule }
    : { tasks: tasks(...ids), schedule };
  if (kind !== "rerun") {
    const rows = await preview(request);
    const cleanup = rows.find(row => row.id === "unload-y");
    assert(cleanup && "dependsOn" in cleanup && "observes" in cleanup);
    assert.deepEqual(cleanup.dependsOn, ["load-y"]);
    assert.deepEqual(cleanup.observes, ["a1", "a2"]);
  }
  const batch = kind === "rerun" ? await host.control("tasks", "rerun") : await host.submit(kind, request);
  if (kind === "rerun") assert.notEqual(batch.id, "tasks");
  else assert.equal(batch.id, kind);

  // 从接管到最后的 audit 全程不查询、不控制宿主。两个推理都进入插件才能解开第一个。
  await waitFor("load-y", "x-only");
  assert.deepEqual(starts.toSorted(), ["load-x", "load-y", "x-only"]);
  releaseY();
  await waitFor("a1", "a2");
  finishA1(failed ? "fail" : undefined);
  await waitFor("after-a1");
  assert(!starts.includes("unload-y"), "A2 仍运行，不能清理");
  finishA2();
  await waitFor("unload-y");
  assert(!starts.includes("load-z"), "清理尚未完成");
  assert(!starts.includes("audit"), "即使 b1 已阻断，观察者仍需等清理完成");
  unload();
  await waitFor("audit");

  const view = await receipt(host, batch.id, v => v.status === (failed ? "failed" : "done"));
  const ran = failed ? ids.filter(id => id !== "load-z" && id !== "b1") : ids;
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
  console.log(kind, "无人轮询，原批回执：" + view.status, starts.join(" → "));
}

async function rerunOne(host: Host) {
  reset();
  await assert.rejects(host.control("tasks", "rerun", "unload-y"), {
    statusCode: 409, message: /(?=.*load-y)(?=.*a1)(?=.*a2)/,
  });
  await assert.rejects(host.control("tasks", "rerun", "after-a1"), { statusCode: 409, message: /a1/ });
  const single = await host.control("tasks", "rerun", "load-y");
  assert.notEqual(single.id, "tasks");
  const view = await receipt(host, single.id);
  assert.deepEqual(view.items.map(i => i.id), ["load-y"]);
  assert.deepEqual(starts, ["load-y"]);
  blocked(await host.query("tasks"), "load-z", "a1");
  console.log("有前置拒绝单项重跑，独立项只执行自己，原回执保留");
}

function fanout(root: string, run: Json = { $job: { id: root } }) {
  return {
    tasks: [...tasks("must", "watch"), { id: root, run }],
    schedule: { relations: { must: { dependsOn: [root] }, watch: { observes: [root] } } },
  };
}

async function cancel(host: Host, whole: boolean) {
  reset();
  const id = whole ? "cancel-all" : "cancel-one";
  const confirm = hold("cancel:ticket-stop");
  await host.submit(id, fanout("stop"));
  await waitFor("stop");
  await host.control(id, "stop", whole ? undefined : "stop");
  await waitFor("cancel:ticket-stop");
  if (!whole) {
    const pending = statuses(await host.query(id));
    assert.equal(pending.must, "queued");
    assert.equal(pending.watch, "queued");
  }
  assert.deepEqual(starts, ["stop", "cancel:ticket-stop"]);
  confirm();
  if (whole) {
    const view = await receipt(host, id, v => v.status === "cancelled");
    assert(view.items.every(item => item.status === "cancelled"));
    assert.deepEqual(starts, ["stop", "cancel:ticket-stop"], "整批取消不能启动观察者");
  } else {
    await waitFor("watch");
    const view = await receipt(host, id, v => v.items.every(item => ["failed", "done", "cancelled"].includes(item.status)));
    blocked(view, "must", "stop");
    assert.deepEqual(statuses(view), { must: "failed", watch: "done", stop: "cancelled" });
  }
  console.log(id, starts);
}

async function pause(host: Host, idle: ReturnType<typeof idleGuard>) {
  reset();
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
  console.log("整批恢复保留单项暂停，观察者等待额度重试成功");
}

async function closeAtSettlement(host: Host) {
  reset();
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
}

const config = await configFor("host");
const idle = idleGuard(60_000, () => assert.fail("验收期间意外闲退"));
let host = await openHost(config, undefined, idle);
idle.block("startup", false);
try {
  await admission(host);
  await switchModels(host, "tasks");
  await switchModels(host, "variants");
  await switchModels(host, "rerun");
  await rerunOne(host);
  await pause(host, idle);
  await cancel(host, false);
  await cancel(host, true);
  await closeAtSettlement(host);
  host = await openHost(config);
  await waitFor("after");
  await receipt(host, "between");
  assert.deepEqual(starts, ["before", "after"]);
  assert((await host.query("cancel-all")).items.every(i => i.status === "cancelled"));
  console.log("结算和派发之间重启，无轮询继续，整批取消仍生效");
} finally {
  for (const gate of gates.values()) gate.resolve();
  await host.close();
}

// 求键的只读子项没有共享键，重启只能靠原位置接续。跨批则只提交同键根项。
async function recover(mode: "restart" | "key" | "shared") {
  reset();
  const config = await configFor(mode);
  const parent = { id: "parent", from: { $read: { id: "remote" } } };
  const run: Json = mode === "key" ? { $keyed: parent }
    : mode === "shared" ? { $keyed: { id: "remote", from: "same-key" } }
    : { $job: { id: "remote" } };
  const finish = hold("resume:ticket-remote");
  let host = await openHost(config);
  try {
    await host.submit("original", fanout("source", run));
    const pending = await receipt(host, "original", v => !["queued", "running"].includes(v.status));
    assert.deepEqual(statuses(pending), { source: "unconfirmed", must: "queued", watch: "queued" });
    assert.equal(pending.status, "unconfirmed");
    assert.deepEqual(starts, ["remote"]);

    if (mode === "shared") {
      await host.submit("retry", { run: { $keyed: { id: "retry", from: "same-key" } } });
    } else {
      await host.close();
      host = await openHost(config);
    }
    await waitFor("resume:ticket-remote");
    const waiting = statuses(await host.query("original"));
    assert(["running", "unconfirmed", "queued"].includes(waiting.source));
    assert.equal(waiting.must, "queued");
    assert.equal(waiting.watch, "queued");
    assert.deepEqual(starts, ["remote", "resume:ticket-remote"]);
    finish();

    const confirmed = "confirmed:ticket-remote";
    if (mode === "shared") {
      const [retry] = (await receipt(host, "retry")).items;
      assert.equal("result" in retry && retry.result, confirmed);
    }
    await waitFor("must", "watch");
    const done = await receipt(host, "original");
    assert.deepEqual(statuses(done), { source: "done", must: "done", watch: "done" });
    const source = done.items.find(item => item.id === "source");
    assert.deepEqual(source && "result" in source && source.result, mode === "key" ? parent : confirmed);
    assert.deepEqual(starts.slice(0, -2), mode === "key"
      ? ["remote", "resume:ticket-remote", "parent"] : ["remote", "resume:ticket-remote"]);
    assert.deepEqual(starts.slice(-2).toSorted(), ["must", "watch"]);
  } finally {
    finish();
    await host.close();
  }
}

await test("根项受理未明，重启凭原票接续后放行两类后继", () => recover("restart"));
await test("求键的只读子项未确认，重启续查成功后才执行父项和后继", () => recover("key"));
await test("另一批同键续查成功，不重启也应交付原批结果并放行后继", () => recover("shared"));
