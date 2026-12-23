import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { connectService, ServiceError } from "@just-run/runtime/service";

const [connect, relay, unavailable] = process.argv.slice(2);
const options = { connect, tokenEnv: "JR_TEST_TOKEN" };
await assert.rejects(connectService(unavailable), /拒绝|连接失败/);
await assert.rejects(connectService({ instance: "absent" }), /未授权/);
const client = await connectService(options);
const other = await connectService({ instance: "desk" });
const proxy = await connectService({ ...options, connect: relay });
assert.equal(client.instance, other.instance);
try {
  const first = await proxy.call("count", "hello").catch(error => error);
  assert(first instanceof ServiceError && first.id);
  assert.equal(first.instance, other.instance);
  assert.equal(first.target, "http://" + relay);
  assert.equal(first.stage, "submit");
  assert.equal(first.status, "unknown");
  async function find(id, done = false) {
    const signal = AbortSignal.timeout(6000);
    for (;;) {
      try {
        const receipt = await other.query(id, { signal });
        if (!done || receipt.status === "done") return receipt;
      } catch (error) {
        if (error.statusCode !== 404) throw error;
      }
      await delay(10, undefined, { signal });
    }
  }
  assert.equal((await find(first.id, true)).items[0].result, 5);
  // 批次号、状态和结果都正确，但不是被请求的动作，不能交付或重发。
  await assert.rejects(proxy.call("count", "hello", { id: "wrong-action" }),
    { id: "wrong-action", action: "count", stage: "submit", status: "unknown", message: /单项回执/ });
  await assert.rejects(proxy.call("count", "hello", { id: "echo-auth" }), error => {
    assert(error instanceof ServiceError && error.status === "failed");
    assert(![error.message, error.cause?.message].some(message => message?.includes(process.env.JR_TEST_TOKEN)),
      "错误和原因不得回显凭据");
    return true;
  });
  await assert.rejects(proxy.call("count", "hello", { id: "wrong-poll", signal: AbortSignal.timeout(6000) }),
    { id: "wrong-poll", stage: "wait", status: "interrupted", message: /单项回执/ });
  await assert.rejects(proxy.call("count", "hello", { id: "changed-execution", signal: AbortSignal.timeout(6000) }),
    { id: "changed-execution", stage: "wait", status: "interrupted", message: /执行身份/ });
  await assert.rejects(proxy.query(undefined), { status: "rejected", stage: "input" });
  await assert.rejects(proxy.submit("missing", null, { id: "unused" }),
    { id: "unused", stage: "submit", status: "rejected", statusCode: 400 });
  await assert.rejects(proxy.call("held", null, { id: "revoked", signal: AbortSignal.timeout(6000) }),
    { id: "revoked", status: "interrupted", stage: "wait", statusCode: 403 });
  assert.equal((await other.query("revoked")).status, "queued");
  await assert.rejects(proxy.submit("count", "hello", { id: "stale" }),
    { id: "stale", instance: other.instance, status: "rejected", message: /实例身份/ });
  await assert.rejects(client.call("fail", null, { id: "failed" }), { id: "failed", status: "failed" });
  await assert.rejects(client.call("unsure", null, { id: "unsure" }), { id: "unsure", status: "unconfirmed" });
  const paused = await client.submit("held", null, { id: "paused" });
  assert.equal(paused.status, "queued");
  const response = await fetch("http://" + connect + "/jobs/paused/pause", {
    method: "POST", headers: { Authorization: "Bearer " + process.env.JR_TEST_TOKEN, "Content-Type": "application/json" },
    body: "{}", signal: AbortSignal.timeout(6000),
  });
  assert.equal(response.status, 200);
  // 对照服务直接返回的身份，不能让 submit 和 query 一起读反字段。
  const original = await response.json();
  const { taskId, executionId } = original.items[0];
  assert(typeof original.submissionId === "string" && typeof taskId === "string" && typeof executionId === "string");
  for (const receipt of [paused, await other.query(paused.id)]) {
    assert.equal(receipt.submissionId, original.submissionId);
    assert.partialDeepStrictEqual(receipt.items[0], { taskId, executionId });
  }
  await assert.rejects(client.call("held", null, { id: "paused" }), { status: "paused" });

  const cancel = new AbortController();
  const stopped = client.call("held", null, { id: "stop-wait", signal: cancel.signal });
  await find("stop-wait");
  cancel.abort();
  await assert.rejects(stopped, { id: "stop-wait", status: "interrupted" });
  assert.equal((await other.query("stop-wait")).status, "queued");
  const closing = client.call("held", null, { id: "keep" });
  await find("keep");
  const stoppedWaiting = assert.rejects(closing, { id: "keep", status: "closed" });
  await Promise.all([client.close(), client.close(), stoppedWaiting]);
  await assert.rejects(client.call("count", "hello"), { status: "closed" });
  assert.equal((await other.query("keep")).status, "queued");
  assert.equal(await other.call("count", "hello"), 5);
} finally {
  await Promise.all([client.close(), proxy.close(), other.close()]);
}
