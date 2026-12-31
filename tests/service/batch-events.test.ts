import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { openClient } from "../../plugins/service/client.ts";
import { serve } from "../../plugins/service/server.ts";
import { loopback } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

test("两个读者独立补读：列表相同也能找到离线期间的 B，复用提交号不混单", async t => {
  const { file, put, cleanup } = await projectWorkspace(t);
  const connect = await loopback();
  function token() {
    const name = "JR_TEST_" + randomUUID().replaceAll("-", "");
    process.env[name] = randomUUID();
    cleanup.defer(() => { delete process.env[name]; });
    return name;
  }
  const reporter = { tokenEnv: token(), source: "lab", object: "one" };
  const auth = { tokenEnv: token(), adminTokenEnv: token(), reporters: [reporter] };
  await put("echo.mjs", "export default input => input");
  const service = await serve(await put("config.json", {
    listen: connect, auth, state: "state", log: "access", init: { plugins: { echo: "./echo.mjs" } },
  }));
  cleanup.defer(async () => { await service.close(); await service.closed; });
  const client = (tokenEnv: string) => openClient({ connect, tokenEnv, signal: AbortSignal.timeout(10_000) });
  const manager = await client(auth.adminTokenEnv);
  const fast = await client(auth.tokenEnv);
  const limited = await client(reporter.tokenEnv);
  assert.equal(fast.health.batchEvents, 1);
  assert.equal(fast.health.admin, false);
  const request = { run: { $echo: { material: "not-public", path: file("private") } } };
  await manager.wait(await manager.submit("A", request));
  const { cursor: after } = await fast.batchEventTail();
  const baseline = await fast.list(0, 1, after);
  assert.deepEqual(await fast.batchEvents({ after }), { after, cursor: after, until: after, items: [] });
  const raw = (query: string, tokenEnv?: string) => fetch("http://" + connect + "/batch-events" + query, {
    headers: tokenEnv ? { Authorization: "Bearer " + process.env[tokenEnv] } : {}, signal: AbortSignal.timeout(5000),
  }).then(async response => { await response.text(); return response.status; });
  assert.equal(await raw(""), 401);
  await assert.rejects(limited.batchEventTail(), { statusCode: 403 });
  await assert.rejects(limited.list(0, 1, after), { statusCode: 403 });
  await assert.rejects(limited.batchEvents({ after }), { statusCode: 403 });
  for (const query of ["?cursor=x", "?limit=1", "?after=", "?after=" + after + "&limit=101", "?after=" + after + "&after=" + after]) {
    assert.equal(await raw(query, auth.tokenEnv), 400);
  }

  const held = await manager.submitHeld("B", request);
  const { submissionId } = held;
  assert(submissionId);
  const at = (await fast.batchEventTail()).cursor;
  const activate = { batchId: "B", submissionId };
  await manager.manage("activate", activate);
  await manager.wait(held);
  await manager.manage("activate", activate);
  await manager.submitHeld("B", request);
  const first = await fast.batchEvents({ after, limit: 1 });
  assert.notEqual(first.cursor, first.until);
  assert.equal(first.cursor, first.items[0].cursor);
  const original = await fast.query(first.items[0].id);
  assert.equal(original.submissionId, submissionId);
  assert.equal(original.status, "done");
  assert.deepEqual(await fast.list(0, 1, at), await fast.list(0, 1), "放行、结算不移动列表");
  await manager.control("B", "cleanup");
  assert.deepEqual(await fast.list(0, 1), baseline);
  await assert.rejects(fast.query("B"), { statusCode: 404 });
  const slow = await client(auth.tokenEnv);
  const history = await slow.batchEvents({ after });
  assert.deepEqual(history.items.map(row => row.kind), ["accepted", "activated", "settled", "removed"]);
  for (const row of history.items) {
    assert.deepEqual(Object.keys(row).sort(), ["cursor", "id", "kind", "sequence", "submissionId"]);
    assert.equal(row.id, "B");
    assert.equal(row.submissionId, submissionId);
  }
  assert(!JSON.stringify(history).includes("not-public"));
  const next = await manager.submitHeld("B", request);
  assert.notEqual(next.submissionId, submissionId);
  await assert.rejects(fast.list(1, 1, at), { statusCode: 409 }, "一删一增，total 相同也须重建");
  const fresh = (await fast.batchEventTail()).cursor;
  assert.partialDeepStrictEqual(await fast.list(1, 1, fresh), { total: 2, items: [{ id: "B", submissionId: next.submissionId }] });

  const second = await fast.batchEvents({ after: first.cursor, until: first.until });
  assert.equal(second.cursor, first.until);
  assert.deepEqual([...first.items, ...second.items], history.items.slice(0, 3));
  assert.deepEqual(await fast.batchEvents({ after, limit: 1, until: first.until }), first);
  const changes = await fast.batchEvents({ after: second.cursor });
  assert.deepEqual(changes.items.map(row => [row.kind, row.submissionId]), [["removed", submissionId], ["accepted", next.submissionId]]);
  assert.deepEqual((await slow.batchEvents({ after: history.cursor })).items, changes.items.slice(1));
  assert(!JSON.stringify(changes).includes(file("private")));
  assert(!(await readFile(file("access"), "utf8")).includes(after), "访问诊断不记录游标");
});

test("旧服务不能忽略基线条件；错位、缺条或越过上界的成功响应不是空页", async () => {
  await using cleanup = new AsyncDisposableStack();
  let capability: number | undefined;
  let reply: unknown;
  let calls = 0;
  const connect = await clientEndpoint(cleanup, async (req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({
      service: "just-run", version: 1, instance: "lab", admin: false, batchEvents: capability,
    }));
    calls++;
    res.end(JSON.stringify(reply));
  });
  const after = "0." + "a".repeat(32);
  const cursor = "1." + "b".repeat(32);
  const until = "2." + "c".repeat(32);
  const old = await openClient({ connect });
  const unsupported = { code: "UNSUPPORTED_BATCH_EVENTS" };
  await assert.rejects(old.batchEventTail(), unsupported);
  await assert.rejects(old.batchEvents({ after }), unsupported);
  await assert.rejects(old.list(0, 1, after), unsupported);
  assert.equal(calls, 0);
  capability = 1;
  const client = await openClient({ connect });
  reply = { offset: 0, limit: 1, total: 1, items: [] };
  await assert.rejects(client.list(0, 1, after), { statusCode: 200, message: /基线/ });
  const receipt = { id: "A", submissionId: "first" };
  reply = { offset: 0, limit: 2, total: 2, items: [receipt, receipt] };
  await assert.rejects(client.list(0, 2, after), { statusCode: 200, message: /基线/ });
  assert.deepEqual(await client.list(0, 2), reply, "普通列表沿用旧协议");
  reply = { after, cursor: after, until: "0." + "d".repeat(32), items: [] };
  await assert.rejects(client.batchEvents({ after }), { statusCode: 200, message: /事件页/ });
  const item = { id: "A", submissionId: "one", kind: "accepted", sequence: 1, cursor };
  const page = { after, cursor, until, items: [item] };
  const query = { after, until, limit: 1 };
  reply = page;
  assert.deepEqual(await client.batchEvents(query), page);
  for (reply of [
    { ...page, after: "0." + "b".repeat(32) }, { ...page, items: [], cursor: after },
    { ...page, cursor: until }, { ...page, until: cursor },
    { ...page, items: [{ ...item, sequence: 2 }] }, { ...page, items: [{ ...item, result: 1 }] },
  ]) {
    await assert.rejects(client.batchEvents(query), { statusCode: 200, message: /事件页/ });
  }
});
