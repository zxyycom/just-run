// node tests/hosting/idle.integration.ts [just-run.min.mjs]。仅后半段子进程使用可选制品。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../../plugins/just-run/service/client.ts";
import { configureInstance, connectInstance } from "../../plugins/just-run/service/instances.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { serve } from "../../plugins/just-run/service/server.ts";
import { lockStore } from "../../packages/runtime/io/file-lock.ts";
import { installHost } from "../support/idle-fixture.ts";
import { loopback } from "../support/loopback.ts";

// Windows 可能在子进程退出后短暂占用其工作目录；只对本测试新建的目录重试清理。
await using lab = {
  path: await mkdtemp(join(tmpdir(), "jr idle-")),
  async [Symbol.asyncDispose]() {
    await rm(this.path, { recursive: true, maxRetries: 8 });
  },
};
const file = (name: string) => join(lab.path, name);
process.env.JR_HOME = file("home");
const listen = await loopback();

let now = 0;
const timers = new Map<() => void, number>();
const clock = {
  now: () => now,
  schedule(at: number, wake: () => void) {
    timers.set(wake, at);
    return () => timers.delete(wake);
  },
};
function tick(ms: number) {
  now += ms;
  for (const [wake, at] of [...timers]) if (at <= now && timers.delete(wake)) wake();
}
async function until(check: () => Promise<boolean>) {
  const end = performance.now() + 8000;
  while (!await check()) {
    assert(performance.now() < end, "等待实例状态超时");
    await delay(20);
  }
}
async function retired(service: { closed: Promise<void> }) {
  const timeout = Promise.withResolvers<never>();
  using timer = setTimeout(() => timeout.reject(new Error("达到闲退阈值后宿主未关闭")), 8000);
  await Promise.race([service.closed, timeout.promise]);
}
const timeout = 100;

const config = file("service.json");
const state = file("jobs.json");
const settings = {
  listen, state, autoStart: true, idleTimeoutMs: timeout, allowAttach: true,
  init: { limits: { cpu: 1 }, plugins: { count: { module: "./count.mjs", uses: { cpu: 1 } } } },
};
await writeFile(config, JSON.stringify(settings));
await writeFile(file("count.mjs"), [
  'import { appendFileSync } from "node:fs";',
  'export default text => { appendFileSync(new URL("calls", import.meta.url), text); return text.length; };',
].join("\n"));
const health = async () => (await connect({ config })).health;
async function blockers() {
  const { idle } = await health();
  assert(object(idle) && Array.isArray(idle.blockers));
  return idle.blockers;
}
const launch = { onDemand: true, clock };
const service = await serve(config, launch);
const job = { run: { $count: "once" } };
let client: Awaited<ReturnType<typeof connect>>;
try {
  client = await connect({ config });
  const [stale] = timers.keys();
  tick(99);
  const giveBack = service.hold("borrow");
  tick(1);
  assert((await blockers()).includes("borrow"));
  const handoff = service.hold("memory");
  giveBack();
  tick(101);
  assert((await blockers()).includes("memory"));
  handoff();
  stale();
  tick(99);
  assert.partialDeepStrictEqual(await health(), { idle: { idleMs: 99, timeoutMs: timeout } });
  await client.manage("pause-limit", { name: "cpu" });
  await client.submit("saved", job);
  await client.control("saved", "pause");
  tick(101);
  assert((await blockers()).includes("paused"));
  await client.control("saved", "resume");
  await client.manage("resume-limit", { name: "cpu" });
  assert.partialDeepStrictEqual(await client.wait("saved", AbortSignal.timeout(5000)), { items: [{ result: 4 }] });
  await client.manage("subscribe", { name: "watch", objects: ["a"], actions: ["count"],
    when: { event: "input" }, request: job });
  tick(200);
  assert((await blockers()).includes("subscription"));
  await client.manage("unsubscribe", { name: "watch" });

  const digest = hash("sha256", "input");
  const upload = request("http://" + listen + "/blobs/" + digest, { method: "PUT", signal: AbortSignal.timeout(8000) });
  try {
    const response = once(upload, "response");
    upload.write("in");
    // 两侧都带超时。任一失败也等另一侧收尾，不能让迟到的探活或 tick 进入下一个现场。
    const outcomes = await Promise.allSettled([
      response.then(async ([res]) => {
        assert.equal(res.statusCode, 200);
        res.resume();
        await once(res, "end");
      }),
      until(async () => (await blockers()).includes("transfer")).then(() => {
        tick(200);
        upload.end("put");
      }),
    ]);
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  } finally {
    upload.destroy();
  }
  await until(async () => !(await blockers()).length);
  tick(99);
  assert.equal((await health()).instance, service.instance);
  tick(1);
  await retired(service);
  await assert.rejects(health(), { refused: true });
} finally {
  await service.close();
}
const restored = await serve(config);
const ticket = { id: "external", owner: "test" };
try {
  const fresh = await connect({ config });
  assert.notEqual(fresh.health.instance, service.instance);
  assert.equal(fresh.health.idle, undefined);
  await assert.rejects(client.query("saved"), /身份|实例/);
  assert.equal((await fresh.submit("saved", job)).status, "done");
  assert.equal(await readFile(file("calls"), "utf8"), "once");
  assert.partialDeepStrictEqual(await fresh.manage("lease", { ...ticket, op: "acquire", uses: { cpu: 1 } }), { status: "granted" });
} finally {
  await restored.close();
}
console.log("旧通知、借用与交接、暂停、订阅、上传、健康不续期、到期重启与原单去重通过");

const held = await serve(config, launch);
try {
  const owner = await connect({ config });
  tick(101);
  assert((await blockers()).includes("external-lease"));
  assert.partialDeepStrictEqual(await owner.manage("lease", { ...ticket, op: "cancel" }), { status: "granted" });
  await owner.manage("pause-limit", { name: "cpu" });
  const waiting = { ...ticket, id: "waiting" };
  assert.partialDeepStrictEqual(await owner.manage("lease", { ...waiting, op: "acquire", uses: { cpu: 1 } }), { status: "queued" });
  await owner.manage("lease", { ...ticket, op: "release" });
  tick(101);
  assert((await blockers()).includes("external-lease"), "无实际用量的排队申请也须保活");
  await owner.manage("resume-limit", { name: "cpu" });
  assert.partialDeepStrictEqual(await owner.manage("lease", { ...waiting, op: "query" }), { status: "granted" });
  await owner.manage("lease", { ...waiting, op: "release" });
  assert.deepEqual(await blockers(), []);
  tick(timeout);
  await retired(held);
} finally {
  await held.close();
}
console.log("外部额度原票恢复、取消未释放、排队保活、获配确认和释放后闲退通过");

// 在到期时移走主文件。真实存储须停止写入，端点和锁保留，迟到的提交明确未受理。
const broken = await serve(config, launch);
try {
  const owner = await connect({ config });
  await rename(state, file("original"));
  tick(timeout);
  await until(async () => (await blockers()).includes("checkpoint-failed"));
  await assert.rejects(lockStore(state).then(async lock => {
    await lock.unlock();
    assert.fail("检查点故障后竟能取得状态锁");
  }), /独占/);
  await assert.rejects(owner.submit("late", job), { statusCode: 503, submission: "rejected" });
  await rename(file("original"), state);
  await assert.rejects(broken.close(), /快照写入失败|状态保存失败/);
} finally {
  // 若前面的断言失败，也要释放故障宿主，且不让预期的关闭错误掩盖原错。
  await broken.close().catch(() => {});
  await broken.closed;
}
const recovered = await serve(config);
try {
  const owner = await connect({ config });
  await assert.rejects(owner.query("late"), { statusCode: 404 });
  assert.equal((await owner.query("saved")).status, "done");
} finally {
  await recovered.close();
}
console.log("检查点故障保留所有权、迟到拒收、显式核对恢复通过");

await assert.rejects(configureInstance("default", listen, true, 0), /idleTimeoutMs/);
const idleTimeoutMs = 1200;
const named = await configureInstance("default", listen, true, idleTimeoutMs);
const deployment = dirname(named.config);
await appendFile(named.config, "init: {plugins: {recover: ./recover.mjs}}\n");
// 只在本次临时实例子进程中退出。故障发生在接续身份落盘之后、动作回执之前。
await writeFile(join(deployment, "recover.mjs"), [
  'import { appendFileSync } from "node:fs";',
  'export default async (_, ctx) => {',
  '  appendFileSync(new URL("dispatches", import.meta.url), "x");',
  '  await ctx.save("upstream-17");',
  '  process.exit(17);',
  '};',
  'export const resume = ticket => ticket;',
].join("\n"));
await installHost(lab.path, process.argv[2]);
const existing = () => connectInstance("default", { connectOnly: true });
const identities = new Set<string>();
async function exited(host: unknown) {
  assert(object(host) && typeof host.pid === "number" && Number.isSafeInteger(host.pid) && host.pid > 0);
  const pid = host.pid;
  await until(async () => {
    try { process.kill(pid, 0); return false; }
    catch (error) { if (object(error) && error.code === "ESRCH") return true; throw error; }
  });
}
try {
  for (let round = 0; round < 2; round++) {
    const { health } = await connectInstance("default");
    assert.partialDeepStrictEqual(health, { idle: { timeoutMs: idleTimeoutMs } });
    identities.add(health.instance);
    assert.equal((await existing()).health.instance, health.instance);
    await exited(health.host);
    await assert.rejects(existing(), { refused: true });
  }
  assert.equal(identities.size, 2);
  if (!process.argv[2]) {
    assert.equal(await readFile(join(deployment, "launches"), "utf8"), "11");
  }
  const manual = await connectInstance("default", { start: true });
  assert.equal(manual.health.idle, undefined);
  // 不仅检查探活字段。越过同一配置的闲退阈值后只连接，不能借自动重启掩盖错误退出。
  await delay(idleTimeoutMs + 100);
  assert.equal((await existing()).health.instance, manual.health.instance);
  await manual.submit("interrupted", { run: { $recover: null } }).catch(error => {
    if (error.submission !== "unknown") throw error;
  });
  await exited(manual.health.host);
  const next = await connectInstance("default");
  assert.notEqual(next.health.instance, manual.health.instance);
  assert.partialDeepStrictEqual(await next.wait("interrupted", AbortSignal.timeout(5000)), {
    status: "done", items: [{ result: "upstream-17" }],
  });
  assert.equal(await readFile(join(deployment, "dispatches"), "utf8"), "x");
  console.log("回环按需启动两轮、自动释放、手动常驻、异常退出后只续查原单通过");
} finally {
  const live = await existing().catch(error => { if (!error.refused) throw error; });
  if (live) {
    await live.shutdown();
    await exited(live.health.host);
  }
}
