import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtempDisposable, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { upstream } from "../examples/generate/upstream.ts";
import { comfy } from "../plugins/generate/channel.ts";
import { createGenerate } from "../plugins/generate/generate.ts";
import { createUpload } from "../plugins/generate/upload.ts";
import { preflight } from "../src/bindings.ts";
import { createBlobs } from "../src/blobs.ts";
import { prepareInputs } from "../src/inputs.ts";
import { object, type Json } from "../src/model.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";
import { createScheduler } from "../src/scheduler.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-generate-"));
await using server = await upstream();
const { origin, calls, hooks } = server;
const root = join(dir.path, "blobs");
const blobs = createBlobs(root);
const state = join(dir.path, "state.json");
const limits = { submit: 1, in_flight: 2, account: 1 };
let denied: string | undefined;
const options = {
  origin, root, model: "fixture", version: "1", authorize: () => true, maxMedia: 3,
  submit: { submit: 1, account: 1 }, inFlight: { in_flight: 1 }, pollMs: 5,
  uploads: { a: ["reference_image"], b: ["reference_image"] },
  module: comfy(({ prompt, orderedMedia }) => ({ "1": { inputs: { text: prompt, media: orderedMedia } } })),
};
function registry(reconcile?: (attempt: string, signal: AbortSignal) => Promise<{ id: string } | "rejected">, timeoutMs?: number) {
  const hosts = ["a", "b"].map(name => [name, createUpload({
    root, version: "1", scope: "fixture", endpoint: origin + "/" + name + "/", authorize: () => name !== denied, timeoutMs,
  })] as const);
  return new Map([...hosts,
    ["generate", createGenerate({ ...options, reconcile })] as const,
    ["wide", createGenerate({ ...options, maxMedia: 10 })] as const,
  ]);
}

function runtime(saved?: { scheduler: unknown; records: Json }, bindings = registry()) {
  const scheduler = createScheduler(limits, saved?.scheduler);
  const host = createRuntime(bindings, saved?.records, scheduler);
  return {
    scheduler, host,
    run(request: Json, batch: string, signal?: AbortSignal) {
      return host.run(expand(request, bindings), batch, signal);
    },
    async restart(next = registry()) {
      await host.drain();
      await writeFile(state, JSON.stringify({ scheduler: scheduler.snapshot(), records: host.snapshot() }));
      return runtime(JSON.parse(await readFile(state, "utf8")), next);
    },
  };
}

const review = registry();
let current = runtime(undefined, review);
const text = "synthetic input";
const digest = hash("sha256", text);
const file = { sha256: digest, size: text.length };
const shot = (from: Json, via = "a") => ({ role: "reference_image", from, via: { ["$" + via]: {} } });
const make = (media: Json[] = []) => ({ run: { $generate: { prompt: "fixture", media } } });
// 已保存准备进度；超限必须明确失败，普通异常会留下需要续查的原单。
const limited = runtime(undefined, review);
limited.scheduler.setLimit("account", 0);
await assert.rejects(limited.run(make(), "exceeded", AbortSignal.timeout(5000)), /超过额度上限/);
assert.equal(limited.host.status("exceeded", "default"), "failed");
assert.equal(calls.submits, 0, "已超限时不等待扩容，也不向渠道发出请求");
const ten = Array.from({ length: 10 }, (_, i) => ({
  id: String(i), ...make([shot({ $file: i % 2 ? "one" : "alias" })]),
}));
const slots = Object.fromEntries([...review].map(([name, b]) => [name, [...(b.slots ?? [])]]));
const upload = async (digest: string, path: string) => {
  if (!await blobs.has(digest)) await blobs.put(digest, createReadStream(path));
};
await Promise.all(["one", "alias"].map(name => writeFile(join(dir.path, name), text)));
const prepare = () => prepareInputs({ tasks: ten }, slots, upload, dir.path);
const batch = await prepare();
assert.deepEqual(await readdir(root), [digest]);
assert.deepEqual(batch, { tasks: ten.map(({ id }) => ({ id, ...make([shot(file)]) })) });
const single = make([shot(file)]);
const alone = { run: { $a: { from: file } } };
const tenImages = make(Array(10).fill(shot(file)));
preflight(expand({ run: { $wide: tenImages.run.$generate } }, review), review);
await assert.rejects(current.run({ ...make(), variants: { over: { media: tenImages.run.$generate.media } } }, "over"),
  /\$generate.*#\/variants\/over\/media.*schema/);
await assert.rejects(current.run(make([{ role: "reference_image", from: file }]), "missing"), /via/);
for (const [first, second] of [["a", "b"], ["b", "a"]]) {
  denied = second;
  await assert.rejects(current.run(make([shot(file, first), shot(file, second)]), "denied-" + second), /未授权/);
  assert.deepEqual([calls.heads, calls.puts, calls.submits], [0, 0, 0],
    second + " 未授权时，不能先探测或上传到 " + first + "，也不能提交生成");
}
denied = undefined;

const results = await current.run(batch, "first");
assert.deepEqual(results.map(row => row.id).sort(), ten.map(row => row.id));
const expected = ten.map((_, i) => {
  const id = "job-" + (i + 1);
  const body = Buffer.from("synthetic:" + id);
  return { id, files: [{ sha256: hash("sha256", body), size: body.length }] };
});
assert.deepEqual(new Set(results.map(row => row.result)), new Set(expected));
assert.deepEqual([calls.puts, calls.submits, calls.peak], [1, 10, 1]);
current = await current.restart();
const before = { ...calls };
assert.deepEqual(await current.run(batch, "first"), results);
assert.deepEqual(calls, before);
await current.run(alone, "standalone");
assert.equal(calls.puts, 1);
assert.ok(calls.heads > before.heads);
server.expire();
await current.run(batch, "repair");
assert.deepEqual([calls.puts, calls.submits], [2, 20]);
await current.run(make([shot(file, "b")]), "other");
assert.equal(calls.puts, 3);
hooks.gate = async (phase, res) => { if (phase === "head") res.writeHead(403).end(); };
await assert.rejects(current.run(single, "unverified"), /核验/);
assert.deepEqual([calls.puts, calls.submits], [3, 21]);
hooks.gate = undefined;
const timed = runtime(undefined, registry(undefined, 500));
const stalled = Promise.withResolvers<void>();
const priorHeads = calls.heads;
hooks.gate = async phase => { if (phase === "head") await stalled.promise; };
try {
  await assert.rejects(timed.run(single, "timeout"), /核验超时/);
  assert(calls.heads > priorHeads, "实际进入上游核验后才超时");
  assert.deepEqual([calls.puts, calls.submits], [3, 21]);
} finally {
  stalled.resolve();
  hooks.gate = undefined;
}
await rm(join(root, digest));
await assert.rejects(current.run(alone, "lost"), /缺失/);
assert.deepEqual(await prepare(), batch);
await current.run(alone, "recovered");
assert.equal(calls.puts, 3);
console.log("10× 同图：存一份、传一次、生成十次；恢复原位置零请求，有效不补传，失效并发补一次，换端点另传，核验异常停止。");

const block = (target: string) => {
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  hooks.gate = async phase => {
    if (target === phase) {
      arrived.resolve();
      await release.promise;
    }
  };
  const deadline = delay(5000, undefined, { ref: false }).then(() => { throw new Error("未进入 " + target); });
  return { arrived: Promise.race([arrived.promise, deadline]), release: release.resolve };
};
const zero = { submit: 0, account: 0, in_flight: 0 };
const usage = () => current.scheduler.usage();
server.expire();
const put = block("put");
const cancelled = new AbortController();
const work = current.run(single, "stop", cancelled.signal);
await put.arrived;
assert.deepEqual(usage(), zero);
await current.run(make(), "ready");
const submitted = calls.submits;
const waiting = current.run(alone, "waiter");
const limit = AbortSignal.timeout(5000);
while (current.host.status("waiter", "default") !== "running") await delay(5, undefined, { signal: limit });
assert.equal(current.scheduler.inspect().filter(row => row.action === "a" && row.status === "running").length, 1,
  "取消前，独立上传和生成准备必须在等同一个在途调用");
cancelled.abort();
put.release();
await assert.rejects(work);
await current.host.drain();
const [uploaded] = await waiting;
assert.deepEqual(uploaded.result, { url: origin + "/a/" + digest, sha256: digest });
assert.equal(calls.submits, submitted);
assert.equal(calls.puts, 4);
const submit = block("submit");
const busy = current.run(make(), "busy");
await submit.arrived;
assert.deepEqual(usage(), { submit: 1, account: 1, in_flight: 1 });
server.expire();
await current.run(alone, "free-upload");
assert.equal(calls.puts, 5);
const poll = block("poll");
submit.release();
await poll.arrived;
assert.deepEqual(usage(), { ...zero, in_flight: 1 });
const download = block("download");
poll.release();
await download.arrived;
assert.deepEqual(usage(), zero);
download.release();
await busy;
assert.equal(calls.peak, 1);
console.log("上传挂起时可提交；停止一个等待者不影响另一个；提交挂起时可上传；提交/在途：1/1 → 0/1 → 0/0。");

hooks.gate = async (phase, response) => { if (phase === "submit") response.destroy(); };
const count = calls.submits + 1;
const unknown = current.run(make(), "unknown");
await assert.rejects(unknown, /受理不明/);
assert.equal(calls.submits, count, "断连必须命中一次实际提交");
assert.deepEqual(usage(), { ...zero, in_flight: 1 });
current = await current.restart();
await assert.rejects(current.run(make(), "unknown"), /受理不明/);
assert.equal(calls.submits, count);
assert.deepEqual(usage(), { ...zero, in_flight: 1 });
current = await current.restart(registry(async () => ({ id: "job-" + count })));
hooks.gate = undefined;
const [reconciled] = await current.run(make(), "unknown");
assert(object(reconciled.result) && reconciled.result.id === "job-" + count);
assert.equal(calls.submits, count);
assert.deepEqual(usage(), zero);
console.log("断连后在途保留 1，恢复未再提交，按对账确认的任务号取件后归零。");

await writeFile(join(dir.path, "one"), "changed input");
await prepare();
const changed = hash("sha256", "changed input");
await current.run({ run: { $a: { from: { sha256: changed, size: 13 } } } }, "changed");
assert.equal(calls.puts, 6);
hooks.gate = async (phase, response) => {
  if (phase === "submit") response.writeHead(400).end(JSON.stringify({ error: "synthetic rejection" }));
};
await assert.rejects(current.run(make(), "reject"), /明确未受理/);
assert.deepEqual(usage(), zero);
console.log("同名换内容另传，链接核验超时与 403 不补传，明确拒绝无剩余占用。");
assert.equal(current.host.status("reject", "default"), "failed");

// 外发意图已保存，但回包前关闭。先确认只留下 sending 才能证明恢复没有走正常回包分支。
const sending = block("submit");
const closing = new AbortController();
const interrupted = current.run(make(), "interrupted", closing.signal);
await sending.arrived;
const sent = calls.submits;
closing.abort("shutdown");
sending.release();
await assert.rejects(interrupted);
await current.host.drain();
assert.deepEqual(usage(), { submit: 1, account: 1, in_flight: 1 });
current = await current.restart();
await assert.rejects(current.run(make(), "interrupted"), /受理不明/);
assert.deepEqual(usage(), { ...zero, in_flight: 1 });
assert.equal(calls.submits, sent);
console.log("回包前关闭：恢复 sending 后不重发，释放提交名额，保留在途 1。");
