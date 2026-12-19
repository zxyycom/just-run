// 独立仓根目录：node workflows/faults.ts。仅使用临时宿主、合成字节和两个回环站点。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { copyFile, mkdir, mkdtempDisposable, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { upstream } from "../examples/generate/upstream.ts";
import { comfy, type Channel } from "../plugins/generate/channel.ts";
import { createGenerate, createUpload } from "../plugins/generate/index.ts";
import { openHost } from "../src/host.ts";
import { object, type Binding, type Json, type Plugin } from "../src/model.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-faults-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");
await using a = await upstream();
await using b = await upstream();
const poll = Promise.withResolvers<void>();
const slowStarted = Promise.withResolvers<void>();
const slow = Promise.withResolvers<void>();
const unpack = Promise.withResolvers<void>();
let unpacking = false;
const late = Promise.withResolvers<void>();
const packed = Promise.withResolvers<void>();
let packing = false;
const polls: string[] = [];

a.hooks.gate = async (phase, res, path) => {
  if (phase === "poll") {
    polls.push(path);
    if (path === "/history/job-1") await poll.promise;
  }
  if (phase === "put" && a.calls.puts === 1) res.writeHead(503, { "x-upload-fault": "upload-offline" }).end();
  if (phase !== "submit") return;
  function error(status: number, code: string, rejected = false) {
    res.writeHead(status).end(JSON.stringify({ code, rejected, message: "sensitive-fixture:" + code, action: "stop-all" }));
  }
  switch (a.submissions.at(-1)) {
    case "slow": slowStarted.resolve(); await slow.promise; break;
    case "late": await late.promise; break;
    case "overtake": return error(500, "X91", true);
    case "first": return error(500, "X91");
    case "second": return error(429, "X92");
    case "third": return error(502, "X93");
    case "wrong-target": return error(429, "NOT_FOUND", true);
    case "content": return error(400, "DENIED", true);
    case "ignored": return error(409, "NON_SYSTEM");
    case "down": return error(503, "OUTAGE");
    case "debt": return error(403, "UNPAID", true);
    case "expired": return error(401, "INVALID_KEY", true);
  }
};
b.hooks.gate = async (phase, res) => {
  if (phase === "download") res.end("synthetic:b:" + b.calls.downloads);
};

const channel: Channel = {
  async submit(input, ctx) {
    if (input.prompt === "overtake") await slowStarted.promise;
    // 渠道已开始异步组包，但还没 POST；此时另一个提交回包触发停发。
    if (input.prompt === "held") {
      packing = true;
      await packed.promise;
    }
    const { status, body } = await ctx.site.request({
      method: "POST", path: "/prompt",
      body: input.media.ref ? [input.prompt, ...input.media.ref] : input.prompt,
      headers: { authorization: { credential: ctx.credential("apiKey"), format: "bearer" } },
    });
    if (input.prompt === "slow") {
      unpacking = true;
      await unpack.promise;
    }
    if (!object(body)) throw new Error("响应无效");
    if (body.prompt_id) return { kind: "pending", taskId: body.prompt_id };
    return { kind: body.rejected === true ? "rejected" : "acceptance-unknown", status, body };
  },
  query: comfy(() => null).query,
};
function classify(result: { reply: unknown } | { error: unknown }) {
  if ("reply" in result && object(result.reply) && object(result.reply.body)) {
    switch (result.reply.body.code) {
      case "OUTAGE": return "site-offline";
      case "UNPAID": return "account-unpaid";
      case "INVALID_KEY": return "credential-invalid";
      case "NON_SYSTEM": return "ignored";
    }
  }
}

const common = { version: "1", root: dir.path, authorize: () => true, timeoutMs: 8000 };
function generate(origin: string, faults?: { account?: string; classify: typeof classify }) {
  return createGenerate({
    ...common, origin, model: "demo", module: channel, maxMedia: 1, uploads: { images: ["ref"] },
    inFlight: { inFlight: 1 }, faults, apiKey: () => "synthetic-key-only",
  });
}
// 受信模块直接导出本次创建的插件函数。版本、Schema、槽位与额度走正常宿主配置。
await writeFile(file("plugins.mjs"), "export const plugins = new Map();");
const { plugins }: { plugins: Map<string, Plugin> } = await import(pathToFileURL(file("plugins.mjs")).href);
const entries: Record<string, Binding> = {
  one: generate(a.origin, { account: "account-A", classify }), two: generate(a.origin, { classify }),
  plain: generate(a.origin), other: generate(b.origin),
  images: createUpload({ ...common, scope: "fixture", endpoint: a.origin + "/a/" }),
};
const specs: Record<string, Omit<Binding, "plugin"> & { module: string }> = {};
for (const [name, { plugin, version, slots, schema, uses }] of Object.entries(entries)) {
  plugins.set(name, plugin);
  const module = name + ".mjs";
  await writeFile(file(module), `
    import { plugins } from "./plugins.mjs";
    const plugin = plugins.get(${JSON.stringify(name)});
    export default plugin.default;
    export const { resume, cancel, key } = plugin;
  `);
  specs[name] = { module, version, slots, schema, uses };
}

const limits = { submit: 3, inFlight: 12 };
async function open(state: string, consecutive?: number | false) {
  const config = file("host.json");
  await writeFile(config, JSON.stringify({ state, log: "events", init: { plugins: specs, limits, consecutive } }));
  return openHost(config);
}
type Item = Awaited<ReturnType<typeof host.query>>["items"][number];
const task = (id: string, target = "one", media: Json[] = []) => ({ id, run: { ["$" + target]: { prompt: id, media } } });
let host = await open("default.json");
async function wait(batch: string, id: string, ready: (item: Item) => boolean) {
  const end = Date.now() + 5000;
  for (;;) {
    const item = (await host.query(batch)).items.find(i => i.id === id);
    assert(item, batch + "/" + id);
    if (ready(item)) return item;
    if (Date.now() > end) assert.fail(batch + " 等待超时：" + JSON.stringify(item));
    await delay(5);
  }
}
const preparing = (item: Item) => object(item.progress) && item.progress.stage === "preparing";
async function run(id: string, status: Item["status"], target = "one", batch = id) {
  await host.submit(batch, { tasks: [task(id, target)] });
  return wait(batch, id, item => item.status === status);
}
async function inspect() {
  const state = await host.manage("inspect", {});
  assert("faults" in state && "usage" in state);
  return state;
}
const unknown = (count: number, stopped = false) => ({ name: a.origin, reason: "unknown", count, stopped });
const restore = (name: string) => host.manage("restore-fault", { name });
const raw = /synthetic-key-only|sensitive-fixture|stop-all|X9[123]|UNPAID|INVALID_KEY|OUTAGE|NOT_FOUND|DENIED|NON_SYSTEM/;
async function privacy(state: string) {
  assert.doesNotMatch(JSON.stringify([await inspect(), await host.list(0, 100)]), raw);
  assert.doesNotMatch(await readFile(file(state), "utf8"), raw, state);
  const journal = file(state + ".journal");
  for (const name of await readdir(journal)) assert.doesNotMatch(await readFile(join(journal, name), "utf8"), raw, state);
}

async function recovery() {
  let seen = 0;
  async function waitForPoll() {
    await wait("live", "live", () => polls.length > seen);
    seen = polls.length;
  }
  await host.submit("live", { tasks: [task("live")] });
  await waitForPoll();
  await run("first", "unconfirmed", "plain");
  assert.deepEqual((await inspect()).faults, [unknown(1)]);
  await run("between", "done", "other");
  await run("second", "unconfirmed", "two");
  await assert.rejects(restore(a.origin), { statusCode: 409 });
  assert.deepEqual((await inspect()).faults, [unknown(2)]);
  await host.close();

  host = await open("default.json", false); // 改动 init 不得覆盖原阈值。
  assert.deepEqual((await inspect()).faults, [unknown(2)]);
  await waitForPoll();
  await host.submit("waiting", { tasks: [task("held", "two")] });
  await wait("waiting", "held", () => packing);
  await host.submit("mixed", { tasks: [task("third"), task("elsewhere", "other")] });
  await wait("mixed", "third", i => i.status === "unconfirmed");
  const stopped = await inspect();
  assert.deepEqual(stopped.faults, [unknown(3, true)]);
  assert.deepEqual(stopped.limits, limits, "停发不改变共享额度");
  packed.resolve();
  await wait("mixed", "elsewhere", i => i.status === "done");
  await wait("waiting", "held", preparing);
  assert.deepEqual((await inspect()).usage, { submit: 0, inFlight: 4 });
  const sent = ["live", "first", "second", "third"];
  assert.deepEqual(a.submissions, sent);
  await host.close();

  host = await open("default.json");
  assert.equal((await host.control("waiting", "pause")).status, "paused");
  await host.control("waiting", "resume");
  await host.manage("set-limit", { name: "submit", value: 4 });
  await run("after", "done", "other");
  await waitForPoll();
  poll.resolve();
  const live = await wait("live", "live", i => i.status === "done");
  assert.partialDeepStrictEqual(live, { result: { id: "job-1" } });
  assert.deepEqual([...new Set(polls)], ["/history/job-1"]);
  assert.deepEqual(b.submissions, ["between", "elsewhere", "after"]);
  assert.deepEqual([a.calls.downloads, b.calls.downloads], [1, 3]);
  assert.deepEqual(a.submissions, sent);
  const resumed = await inspect();
  assert.equal(resumed.limits.submit, 4);
  assert.deepEqual(resumed.faults, [unknown(3, true)], "批次恢复和调额不能解除停发");
  await privacy("default.json");
  const response = await restore(a.origin);
  assert("faults" in response);
  assert.deepEqual(response.faults, []);
  await assert.rejects(restore(a.origin), { statusCode: 409 });
  await wait("waiting", "held", i => i.status === "done");
  assert.deepEqual(a.submissions, [...sent, "held"]);
  const restored = await inspect();
  assert.equal(restored.limits.submit, 4, "恢复依赖不能回滚调额");
  assert.deepEqual(restored.usage, { submit: 0, inFlight: 3 });
  console.log("默认 3：跨批异码，第 2 次后重启仍累计；停发重启后原单续查取件、异站继续，恢复仅补 held，不明占位 3。");
}

async function interruptions() {
  // 首项仍在等响应时，第二项已明确拒单；未解释的 5xx 仍计一次站点故障。
  const before = a.submissions.length;
  await host.submit("race", { tasks: [task("slow"), task("overtake")] });
  await wait("race", "overtake", i => i.status === "failed");
  assert.deepEqual((await inspect()).faults, [unknown(1)]);
  // 发出顺序为 成功/错/错，回包为 错/成功/错，解包完成为 错/错/成功。
  // 三种顺序的连续错误数分别为 2、1、0。
  slow.resolve();
  await wait("race", "slow", () => unpacking);
  await run("second", "unconfirmed", "plain", "after-slow");
  unpack.resolve();
  await wait("race", "slow", i => i.status === "done");
  assert.deepEqual((await inspect()).faults, [unknown(1)], "按回包顺序累计，不能按发送或解包完成顺序");
  await run("wrong-target", "failed");
  assert.deepEqual(a.submissions.slice(before), ["slow", "overtake", "second", "wrong-target"]);
  assert.deepEqual((await inspect()).faults, []);
  for (const id of ["content", "ignored"]) {
    const start = a.submissions.length;
    await run("second", "unconfirmed", "plain", "before-" + id);
    assert.deepEqual((await inspect()).faults, [unknown(1)]);
    await run(id, id === "ignored" ? "unconfirmed" : "failed");
    assert.deepEqual(a.submissions.slice(start), ["second", id]);
    assert.deepEqual((await inspect()).faults, []);
  }
  console.log("首项未回包仍可并发，按回包顺序累计；5xx 拒单仍计数，成功、429 虚报、内容拒单和非系统错误打断计数。");
}

async function accounts() {
  await host.close();
  host = await open("accounts.json");
  const before = a.submissions.length;
  await run("debt", "failed");
  assert.deepEqual((await inspect()).faults, [{ name: "account-A", reason: "account-unpaid", count: 1, stopped: true }]);
  await host.submit("new", { tasks: [task("same"), task("expired", "two")] });
  await wait("new", "expired", i => i.status === "failed");
  const invalid = (await inspect()).faults.find(f => f.reason === "credential-invalid");
  assert(invalid?.stopped && invalid.name !== a.origin && invalid.name !== "account-A");
  // 关机合并会清掉运行中的增量，重启后单查快照看不到曾经写出的原始账号错误。
  await privacy("accounts.json");
  // 重建同名同版本实例；换临时模块路径以避开 Node 的 import 缓存，内容和配置摘要不变。
  await host.close();
  plugins.set("two", generate(a.origin, { classify }).plugin);
  await copyFile(file("two.mjs"), file("reloaded.mjs"));
  specs.two.module = "reloaded.mjs";
  host = await open("accounts.json");
  await privacy("accounts.json");
  assert.deepEqual((await inspect()).faults.find(f => f.name === invalid.name), invalid);
  await host.submit("unbound", { tasks: [task("blocked", "two"), task("another", "plain")] });
  await wait("unbound", "another", i => i.status === "done");
  assert.deepEqual(a.submissions.slice(before), ["debt", "expired", "another"], "重建后未恢复的账号不能外发");
  await restore("account-A");
  await wait("new", "same", i => i.status === "done");
  assert.deepEqual((await inspect()).faults, [invalid]);
  assert.deepEqual(a.submissions.slice(before), ["debt", "expired", "another", "same"]);
  await restore(invalid.name);
  await wait("unbound", "blocked", i => i.status === "done");
  assert.deepEqual(a.submissions.slice(before), ["debt", "expired", "another", "same", "blocked"]);
  console.log("欠费与凭据失效分别停对应账号，重建实例后停发仍有效且不误停其他实例；逐个恢复不重发拒单。");
}

async function uploads() {
  async function via(data: string) {
    const sha256 = hash("sha256", data);
    await writeFile(file(sha256), data, { flag: "wx" });
    return [{ role: "ref", from: { sha256, size: data.length }, via: { $images: {} } }];
  }
  const before = a.submissions.length;
  await host.submit("bad", { tasks: [task("bad", "one", await via("a"))] });
  await wait("bad", "bad", i => i.status === "unconfirmed");
  const name = a.origin + "/a/";
  assert.deepEqual((await inspect()).faults, [{ name, reason: "upload-offline", count: 1, stopped: true }]);
  const heads = a.calls.heads;
  const ready = a.origin + "/ready";
  await host.submit("images", { tasks: [
    task("need", "one", await via("b")), task("url", "one", [{ role: "ref", from: ready }]),
  ] });
  await wait("images", "url", i => i.status === "done");
  assert.equal(a.calls.heads, heads);
  assert.equal(a.calls.puts, 1);
  assert.deepEqual(a.submissions.slice(before), [["url", ready]]);
  await privacy("default.json");
  await restore(name);
  await wait("images", "need", i => i.status === "done");
  assert.equal(a.calls.puts, 2);
  assert.deepEqual(a.submissions.slice(before), [["url", ready], ["need", name + hash("sha256", "b")]]);
  console.log("图床停发只挡新上传，已有 URL 可提交；恢复仅补待发项。");
}

async function options() {
  await host.close();
  for (const value of [1, 2.5]) await assert.rejects(async () => (await open("invalid.json", value)).close(), /consecutive/);
  host = await open("custom.json", 2);
  const start = a.submissions.length;
  await host.submit("late", { tasks: [task("late")] });
  await wait("late", "late", () => a.submissions.includes("late"));
  await run("first", "unconfirmed");
  await run("second", "unconfirmed");
  assert.deepEqual((await inspect()).faults, [unknown(2, true)]);
  late.resolve();
  await wait("late", "late", i => i.status === "done");
  assert.deepEqual(a.submissions.slice(start), ["late", "first", "second"]);
  assert.deepEqual((await inspect()).faults, [unknown(2, true)], "迟到的成功回包不能解除停发");
  await privacy("custom.json");
  await host.close();

  host = await open("off.json", false);
  const before = a.submissions.length;
  for (const id of ["first", "second", "third", "down"]) await run(id, "unconfirmed");
  const offline = { name: a.origin, reason: "site-offline", count: 1, stopped: true };
  assert.deepEqual((await inspect()).faults, [offline]);
  await privacy("off.json");
  await host.submit("stop", { tasks: [task("later", "two"), task("next", "other")] });
  await wait("stop", "next", i => i.status === "done");
  await wait("stop", "later", preparing);
  // 只阻断本次恢复写入，保留最后成功的快照。保存失败不能导致新外发。
  await rename(file("off.json"), file("stopped.json"));
  await mkdir(file("off.json"));
  await assert.rejects(restore(a.origin), { statusCode: 503 });
  await assert.rejects(host.close(), /保存失败/);
  // 恢复原主文件与同代增量的配对，不能把检查点当作最新状态单独重开。
  await rename(file("off.json"), file("obstruction"));
  await rename(file("stopped.json"), file("off.json"));
  host = await open("off.json");
  assert.deepEqual((await inspect()).faults, [offline]);
  assert.deepEqual(a.submissions.slice(before), ["first", "second", "third", "down"]);
  await restore(a.origin);
  await wait("stop", "later", i => i.status === "done");
  assert.deepEqual(a.submissions.slice(before), ["first", "second", "third", "down", "later"]);
  assert.equal((await inspect()).usage.inFlight, 4);
  console.log("自定义 2 生效，迟到的成功不解禁，拒绝 1 和小数；false 仍按明确证据停站，恢复写入失败后重开仍停发。");
}

try {
  await recovery();
  await interruptions();
  await uploads();
  await options();
  await accounts();
} finally {
  poll.resolve();
  slowStarted.resolve();
  slow.resolve();
  unpack.resolve();
  late.resolve();
  packed.resolve();
  await host.close();
}
assert.doesNotMatch(await readFile(file("events"), "utf8"), raw);
console.log("管理视图、回执、快照、日志未出现合成凭据、原始错误码、消息或上游动作。");
