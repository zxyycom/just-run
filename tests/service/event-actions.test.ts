import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import type { Context } from "@just-run/contracts";
import type { Json } from "@just-run/contracts/values";
import { emit, observe, subscribe, unsubscribe } from "../../plugins/events/actions.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

const report = { source: "balance", object: "account", sequence: 7 };
const sample = { $sample: "account" };

async function receiver(t: TestContext, reply: (res: ServerResponse) => void) {
  const tokenEnv = "JR_EVENT_PROBE";
  t.mock.property(process, "env", { ...process.env, [tokenEnv]: "probe" });
  const { cleanup, put } = await projectWorkspace(t);
  const calls: unknown[] = [];
  const connect = await clientEndpoint(cleanup, async (req, res) => {
    if (req.url !== "/health") calls.push([req.method, req.url, await json(req)]);
    if (req.headers.authorization !== "Bearer probe") return res.writeHead(401).end('{"error":"需要授权"}');
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "events", admin: true }));
    }
    reply(res);
  });
  const config = await put("service.json", { listen: connect, auth: { local: true } });
  return { calls, admin: { config, tokenEnv }, reporter: { connect, tokenEnv } };
}

// 直接调用动作，避免执行器自己的取消检查掩盖客户端漏传 signal。
test("事件动作只发指定字段，订阅保留请求，观测先采样；等待回执时取消不重发", { timeout: 10_000 }, async t => {
  let cancel: AbortController | undefined;
  const { calls, admin, reporter } = await receiver(t, res => {
    // 收到完整请求后取消，不发回执。漏传 signal 时主动断开，超时不能冒充取消。
    if (cancel && !cancel.signal.aborted) {
      res.setTimeout(3_000, () => { calls.push(["等待取消超时"]); res.destroy(); });
      return cancel.abort();
    }
    res.end('{"triggers":[]}');
  });
  const registration = {
    name: "low", actions: ["notify"], objects: ["account"], when: { source: "balance", below: 20, reset: 30 },
    request: { run: { $notify: "$trigger.value" } },
  };
  const cases: {
    expected: unknown[]; result: Json; run: (ctx: Pick<Context, "signal" | "get">) => Promise<Json>;
  }[] = [
    { expected: [["POST", "/manage/subscribe", registration]], result: { id: "low" },
      run: ctx => subscribe({ ...admin, ...structuredClone(registration) }, ctx) },
    { expected: [["POST", "/manage/unsubscribe", { name: "other" }]], result: { id: "other" },
      run: ctx => unsubscribe({ ...admin, name: "other" }, ctx) },
    { expected: [["get", sample], ["POST", "/manage/observe", { ...report, value: 0 }]], result: { accepted: true },
      run: ctx => observe({ ...reporter, ...report, value: { ...sample } }, ctx) },
    { expected: [["POST", "/manage/event", report]], result: { accepted: true },
      run: ctx => emit({ ...reporter, ...report }, ctx) },
  ];
  const get = async (value: Json) => { calls.push(["get", value]); return 0; };
  for (const { expected, result, run } of cases) {
    assert.deepEqual(await run({ signal: t.signal, get }), result);
    assert.deepEqual(calls.splice(0), expected);
    cancel = new AbortController();
    await assert.rejects(run({ signal: cancel.signal, get }), { name: "AbortError" });
    assert(cancel.signal.aborted, "只能在服务收到请求后取消");
    assert.deepEqual(calls.splice(0), expected);
    cancel = undefined;
  }
});

test("采样失败、连接冲突或已取消不发管理请求；服务拒绝或丢回执不报成功、不重发", async t => {
  let drop = false;
  const { calls, admin, reporter } = await receiver(t, res => {
    if (drop) return res.destroy();
    res.writeHead(403).end('{"error":"未授权"}');
  });
  const failure = new Error("采样失败");
  const get = async (value: Json) => { calls.push(["get", value]); throw failure; };
  const ctx = { signal: t.signal };
  const observation = { ...reporter, ...report, value: { ...sample } };
  await assert.rejects(observe(observation, { ...ctx, get }), error => error === failure);
  assert.deepEqual(calls.splice(0), [["get", sample]]);
  await assert.rejects(emit({ ...admin, ...reporter, ...report }, ctx), /config.*connect/);
  const signal = AbortSignal.abort();
  await assert.rejects(emit({ ...reporter, ...report }, { signal }), { name: "AbortError" });
  await assert.rejects(observe(observation, { signal, get }), { name: "AbortError" });
  assert.deepEqual(calls, []);
  await assert.rejects(emit({ ...reporter, ...report }, ctx), { statusCode: 403, message: /未授权/ });
  assert.deepEqual(calls.splice(0), [["POST", "/manage/event", report]]);
  drop = true;
  await assert.rejects(emit({ ...reporter, ...report }, ctx), /响应不明.*查询原入口/);
  assert.deepEqual(calls, [["POST", "/manage/event", report]]);
});
