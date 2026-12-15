import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { upstream } from "../examples/generate/upstream.ts";
import { comfy, type Channel } from "../plugins/generate/channel.ts";
import { createFaultLimit, type FaultState, type SubmissionFaults } from "../plugins/generate/faults.ts";
import { createGenerate } from "../plugins/generate/generate.ts";
import { object, type Binding, type Json, type Quotas } from "../src/model.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

// node workflows/faults.ts。仅为候选判据和范围；示例里的码、阈值、额度均不作为默认值。
await using dir = await mkdtempDisposable(join(tmpdir(), "jr-faults-"));
await using a = await upstream();
await using b = await upstream();
const deadline = AbortSignal.timeout(15_000);
async function until(ready: () => boolean) {
  while (!ready()) await delay(5, undefined, { signal: deadline });
}

// 两站都从 job-1 编号，默认响应会并发发布同一摘要。让 B 返回独立内容，保留跨站并发。
b.hooks.gate = async (phase, res) => {
  if (phase === "download") res.end("synthetic:b:" + b.calls.downloads);
};

let releasePoll = false;
let releaseFault = false;
a.hooks.gate = async (phase, res, path) => {
  if (phase === "poll" && path === "/history/job-1") await until(() => releasePoll);
  if (phase !== "submit") return;
  function error(status: number, code: string, rejected: boolean) {
    res.writeHead(status).end(JSON.stringify({ code, rejected, message: "sensitive-fixture", action: "stop-all" }));
  }
  switch (a.submissions.at(-1)) {
    case "down": await until(() => releaseFault); return error(503, "OUTAGE", false);
    case "debt": return error(403, "UNPAID", true);
    case "wrong-target": return error(429, "NOT_FOUND", true);
    case "content": return error(400, "DENIED", true);
    case "unknown": return error(500, "OTHER", false);
  }
};

const module: Channel = {
  async submit(input, ctx) {
    const { status, body } = await ctx.site.request({ method: "POST", path: "/prompt", body: input.prompt });
    if (!object(body)) throw new Error("响应无效");
    if (body.prompt_id) return { kind: "pending", taskId: body.prompt_id };
    return { kind: body.rejected === true ? "rejected" : "acceptance-unknown", status, body };
  },
  query: comfy(() => null).query,
};
const classify: SubmissionFaults["classify"] = result => {
  if ("reply" in result && object(result.reply) && object(result.reply.body)) {
    if (result.reply.body.code === "OUTAGE") return "site-offline";
    if (result.reply.body.code === "UNPAID") return "account-unpaid";
  }
};

let saving = false;
let releaseSave = false;
const uploads: string[] = [];
type Saved = {
  limits: Quotas; scheduler: unknown; records: Json;
  site: FaultState | null; account: FaultState | null; images: FaultState | null;
};

function start(saved?: Saved) {
  const limits: Quotas = saved?.limits ?? { submit: 3, inFlight: 6, siteA: 2, account: 1, images: 1 };
  const scheduler = createScheduler(limits, saved?.scheduler);
  const control = {
    current: (name: string) => limits[name],
    setLimit(name: string, value: number) {
      scheduler.setLimit(name, value);
      limits[name] = value;
    },
  };
  const site = createFaultLimit({ ...control, name: "siteA", stopOn: ["site-offline"] }, saved?.site);
  const account = createFaultLimit({ ...control, name: "account", stopOn: ["account-unpaid"] }, saved?.account);
  const images = createFaultLimit({ ...control, name: "images", stopOn: ["upload-offline"] }, saved?.images);
  const common = { version: "1", model: "demo", module, root: dir.path, maxMedia: 1, authorize: () => true,
    uploads: { images: ["ref"] }, inFlight: { inFlight: 1 } };
  const registry = new Map<string, Binding>([
    ["one", createGenerate({ ...common, origin: a.origin, faults: { dependencies: [site, account], classify } })],
    ["two", createGenerate({ ...common, origin: a.origin, faults: { dependencies: [site], classify } })],
    ["other", createGenerate({ ...common, origin: b.origin })],
    ["images", {
      version: "1", uses: { [images.name]: 1 },
      plugin: { default(input, ctx) {
        images.check();
        if (!object(input) || !object(input.from) || typeof input.from.sha256 !== "string") return ctx.fail("缺少摘要");
        uploads.push(input.from.sha256);
        if (uploads.length === 1) {
          images.observe("upload-offline");
          return ctx.fail("合成图床停服");
        }
        return { url: a.origin + "/asset", sha256: input.from.sha256 };
      } },
    }],
  ]);
  const runtime = createRuntime(registry, saved?.records, scheduler, async () => {
    if (saving || saved) return;
    const calls = runtime.snapshot();
    if (Array.isArray(calls) && calls.some(c => object(c) && object(c.positions)
      && Object.hasOwn(c.positions, JSON.stringify(["second", "held"])) && object(c.progress) && c.progress.stage === "sending")) {
      saving = true;
      await until(() => releaseSave);
    }
  });
  function run(batch: string, id: string, target = "one", media: Json[] = [], signal = deadline) {
    const tasks = expand({ tasks: [{ id, run: { ["$" + target]: { prompt: id, media } } }] }, registry);
    return runtime.run(tasks, batch, signal);
  }
  return { limits, site, account, images, scheduler, runtime, run, control };
}

let h = start();
const live = h.run("first", "live");
await until(() => a.calls.polls === 1);
const outage = assert.rejects(h.run("first", "down"), /受理不明/);
await until(() => a.calls.submits === 2);
const closing = new AbortController();
const waiting = assert.rejects(h.run("second", "held", "two", [], closing.signal), /已取消等待/);
await until(() => saving);
releaseFault = true;
await outage;
assert.equal(h.limits.siteA, 0);
releaseSave = releasePoll = true;
await Promise.all([live, h.run("second", "elsewhere", "other")]);
assert.deepEqual(a.submissions, ["live", "down"]);
assert.deepEqual(b.submissions, ["elsewhere"]);
assert.deepEqual([a.calls.downloads, b.calls.downloads], [1, 1]);
assert.equal(h.scheduler.usage().inFlight, 1);
closing.abort("shutdown");
await waiting;
await h.runtime.drain();

const state = join(dir.path, "state.json");
await writeFile(state, JSON.stringify({ limits: h.limits, site: h.site.snapshot(),
  account: h.account.snapshot(), images: h.images.snapshot(),
  scheduler: h.scheduler.snapshot(), records: h.runtime.snapshot() } satisfies Saved), { flag: "wx" });
const encoded = await readFile(state, "utf8");
assert.doesNotMatch(encoded, /sensitive-fixture|stop-all/);
h = start(JSON.parse(encoded));
assert.deepEqual(h.site.snapshot(), { name: "siteA", reason: "site-offline", count: 1, previous: 2 });
const continued = h.run("second", "held", "two");
await h.run("third", "more", "other");
assert.deepEqual(a.submissions, ["live", "down"]);
h.site.restore();
await continued;
assert.equal(h.limits.siteA, 2);
await assert.rejects(h.run("first", "down"), /受理不明/);
await h.run("first", "live");
assert.deepEqual(a.submissions, ["live", "down", "held"]);
assert.equal(h.scheduler.usage().inFlight, 1);
console.log("同站两批：停发跨过提交意图保存窗口，异站可发、原单可取；JSON 重建后按 2 恢复，仅新发 held，不明占位 1。");

const beforeRejects = a.submissions.length;
for (const id of ["wrong-target", "content", "unknown"]) {
  await assert.rejects(h.run("reject", id), id === "unknown" ? /受理不明/ : /明确未受理/);
  assert.equal(h.limits.siteA, 2);
  assert.equal(h.limits.account, 1);
}
await assert.rejects(h.run("reject", "debt"), /明确未受理/);
assert.equal(h.limits.account, 0);
assert.equal(h.scheduler.usage().inFlight, 2);
const sameAccount = h.run("next", "same");
await h.run("next", "another", "two");
assert.equal(a.submissions.includes("same"), false);
h.account.restore();
await sameAccount;
await assert.rejects(h.run("reject", "debt"), /原调用已失败/);
assert.deepEqual(a.submissions.slice(beforeRejects), ["wrong-target", "content", "unknown", "debt", "another", "same"]);
console.log("429 虚报、单项拒绝、未知错误均未停站。欠费仅停对应账号，另一账号继续；恢复未重发失败项。");

const via = (digit: string) => [{ role: "ref", from: { sha256: digit.repeat(64), size: 1 }, via: { $images: {} } }];
await assert.rejects(h.run("upload", "bad", "one", via("a")), /合成图床停服/);
const beforeUpload = a.submissions.length;
const needUpload = h.run("upload", "need", "one", via("b"));
await h.run("upload", "url", "one", [{ role: "ref", from: a.origin + "/ready" }]);
assert.equal(uploads.length, 1);
assert.equal(h.limits.images, 0);
h.images.restore();
await needUpload;
assert.deepEqual(uploads, ["a".repeat(64), "b".repeat(64)]);
assert.deepEqual(a.submissions.slice(beforeUpload), ["url", "need"]);
console.log("图床停发仅阻断嵌套上传，已有 URL 直接提交，显式恢复后仅待发项继续。");

h.site.observe("gateway-crash");
h.site.observe("gateway-crash");
assert.equal(h.site.snapshot(), null);
const policy = { ...h.control, name: "siteA", stopOn: [], consecutive: 2 };
const counted = createFaultLimit(policy);
counted.observe("gateway-crash");
counted.observe();
counted.observe("gateway-crash");
counted.observe("engine-crash");
assert.equal(h.limits.siteA, 2);
const restored = createFaultLimit(policy, counted.snapshot());
restored.observe("engine-crash");
assert.equal(h.limits.siteA, 0);
restored.restore();
assert.equal(h.limits.siteA, 2);
console.log("仅显式阈值 2 触发同类连续故障停发；无证据和异类错误均打断，计数可接续。");
