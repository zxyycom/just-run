import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import type { Context } from "@just-run/contracts";
import type { Json } from "@just-run/contracts/values";
import { emit, observe, subscribe, unsubscribe } from "../../plugins/events/actions.ts";
import { listen } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

const report = { source: "balance", object: "account", sequence: 7 };
const sample = { $sample: "account" };

async function receiver(t: TestContext, reply: (res: ServerResponse) => void) {
  const tokenEnv = "JR_EVENT_PROBE";
  t.mock.property(process, "env", { [tokenEnv]: "probe" });
  const { cleanup, put } = await projectWorkspace(t);
  const calls: unknown[] = [];
  const server = cleanup.use(createServer(async (req, res) => {
    res.setHeader("X-Just-Run", "1");
    if (req.url !== "/health") calls.push([req.method, req.url, await json(req)]);
    if (req.headers.authorization !== "Bearer probe") return res.writeHead(401).end('{"error":"需要授权"}');
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "events", admin: true }));
    }
    reply(res);
  }));
  const connect = await listen(server);
  const config = await put("service.json", { listen: connect, auth: { local: true } });
  return { calls, admin: { config, tokenEnv }, reporter: { connect, tokenEnv } };
}

// 直接调用原动作，不让外层执行器的取消检查掩盖客户端漏传 signal。
function context(signal: AbortSignal, get: Context["get"]) {
  return { signal, get } as Context;
}

test("事件动作只发指定字段，订阅保留请求，观测先采样；等待回执时取消不重发", async t => {
  let cancel: AbortController | undefined;
  const { calls, admin, reporter } = await receiver(t, res => {
    // 不发回执，避免只等成功返回后再检查 signal 的实现也能通过。
    if (cancel) return cancel.abort();
    res.end('{"triggers":[]}');
  });
  const registration = {
    name: "low", actions: ["notify"], objects: ["account"], when: { source: "balance", below: 20, reset: 30 },
    request: { run: { $notify: "$trigger.value" } },
  };
  const cases = [
    { expected: [["POST", "/manage/subscribe", registration]], result: { id: "low" },
      run: (ctx: Context) => subscribe({ ...admin, ...structuredClone(registration) }, ctx) },
    { expected: [["POST", "/manage/unsubscribe", { name: "other" }]], result: { id: "other" },
      run: (ctx: Context) => unsubscribe({ ...admin, name: "other" }, ctx) },
    { expected: [["get", sample], ["POST", "/manage/observe", { ...report, value: 0 }]], result: { accepted: true },
      run: (ctx: Context) => observe({ ...reporter, ...report, value: { ...sample } }, ctx) },
    { expected: [["POST", "/manage/event", report]], result: { accepted: true },
      run: (ctx: Context) => emit({ ...reporter, ...report }, ctx) },
  ];
  const get = async (value: Json) => { calls.push(["get", value]); return 0; };
  for (const { expected, result, run } of cases) {
    assert.deepEqual(await run(context(t.signal, get)), result);
    assert.deepEqual(calls.splice(0), expected);
    cancel = new AbortController();
    await assert.rejects(run(context(cancel.signal, get)), { name: "AbortError" });
    assert.deepEqual(calls.splice(0), expected);
    cancel = undefined;
  }
});

test("采样失败、连接冲突或已取消不发管理请求；服务拒绝时不报成功、不重发", async t => {
  const { calls, admin, reporter } = await receiver(t, res => res.writeHead(403).end('{"error":"未授权"}'));
  const ctx = context(t.signal, async () => { throw new Error("采样失败"); });
  await assert.rejects(observe({ ...reporter, ...report, value: sample }, ctx), /采样失败/);
  await assert.rejects(emit({ ...admin, ...reporter, ...report }, ctx), /config.*connect/);
  await assert.rejects(emit({ ...reporter, ...report }, context(AbortSignal.abort(), ctx.get)), { name: "AbortError" });
  assert.deepEqual(calls, []);
  await assert.rejects(emit({ ...reporter, ...report }, ctx), { statusCode: 403 });
  assert.deepEqual(calls, [["POST", "/manage/event", report]]);
});
