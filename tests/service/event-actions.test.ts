import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import type { Json } from "@just-run/contracts/values";
import { emit, observe, subscribe, unsubscribe } from "../../plugins/events/actions.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

const report = { source: "balance", object: "account", sequence: 7 };
const sample = { $sample: "account" };

async function receiver(t: TestContext, reply: (res: ServerResponse) => void) {
  const tokenEnv = "JR_EVENT_PROBE";
  t.mock.property(process, "env", { ...process.env, [tokenEnv]: "probe" });
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const calls: unknown[] = [];
  const connect = await clientEndpoint(cleanup, async (req, res) => {
    if (req.url !== "/health") calls.push([req.method, req.url, await json(req)]);
    if (req.headers.authorization !== "Bearer probe") return res.writeHead(401).end('{"error":"需要授权"}');
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "events", admin: true }));
    }
    reply(res);
  });
  return { calls, target: { connect, tokenEnv } };
}

test("订阅原样发送请求，退订只发名称；观测先采样，取消等待不重发", { timeout: 10_000 }, async t => {
  let cancel: AbortController | undefined;
  const { calls, target } = await receiver(t, res => {
    if (!cancel) return res.end('{"triggers":[]}');
    // 收完请求才取消；漏传 signal 时断开而不是让超时冒充取消。
    res.setTimeout(3_000, () => res.destroy());
    cancel.abort();
  });
  const registration = {
    name: "low", actions: ["notify"], objects: ["account"], when: { source: "balance", below: 20, reset: 30 },
    request: { run: { $notify: "$trigger.value" } },
  };
  const ctx = { signal: t.signal };
  assert.deepEqual(await subscribe({ ...target, ...structuredClone(registration) }, ctx), { id: "low" });
  assert.deepEqual(await unsubscribe({ ...target, name: "other" }, ctx), { id: "other" });
  assert.deepEqual(calls.splice(0), [
    ["POST", "/manage/subscribe", registration], ["POST", "/manage/unsubscribe", { name: "other" }],
  ]);

  const get = async (value: Json) => { calls.push(["get", value]); return 0; };
  const observation = { ...target, ...report, value: { ...sample } };
  const expected = [["get", sample], ["POST", "/manage/observe", { ...report, value: 0 }]];
  assert.deepEqual(await observe(observation, { ...ctx, get }), { accepted: true });
  assert.deepEqual(calls.splice(0), expected);
  cancel = new AbortController();
  await assert.rejects(observe(observation, { signal: cancel.signal, get }), { name: "AbortError" });
  assert(cancel.signal.aborted);
  assert.deepEqual(calls, expected);
});

test("采样失败或已取消不发管理请求；拒绝或丢回执不报成功、不重发", async t => {
  let drop = false;
  const { calls, target } = await receiver(t, res => {
    if (drop) return res.destroy();
    res.writeHead(403).end('{"error":"未授权"}');
  });
  const failure = new Error("采样失败");
  const get = async (value: Json) => { calls.push(["get", value]); throw failure; };
  const input = { ...target, ...report };
  const observation = { ...input, value: { ...sample } };
  await assert.rejects(observe(observation, { signal: AbortSignal.abort(), get }), { name: "AbortError" });
  assert.deepEqual(calls, []);
  await assert.rejects(observe(observation, { signal: t.signal, get }), error => error === failure);
  assert.deepEqual(calls.splice(0), [["get", sample]]);
  await assert.rejects(emit(input, { signal: t.signal }), { statusCode: 403, message: /未授权/ });
  assert.deepEqual(calls.splice(0), [["POST", "/manage/event", report]]);
  drop = true;
  await assert.rejects(emit(input, { signal: t.signal }), /响应不明.*查询原入口/);
  assert.deepEqual(calls, [["POST", "/manage/event", report]]);
});
