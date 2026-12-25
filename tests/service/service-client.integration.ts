// node tests/service/service-client.integration.ts：两个项目只挂载服务项目，业务动作只存在于回环服务。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect } from "../../plugins/just-run/service/client.ts";
import { object, type Json } from "../../packages/runtime/core/model.ts";
import { loadProject } from "../../plugins/project/loader.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../packages/runtime/core/runtime.ts";
import { serve } from "../../plugins/just-run/service/server.ts";
import { listen, loopback } from "../support/loopback.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-service-client-"));
const file = (name: string) => join(dir.path, name);
process.env.JR_HOME = file("home");

async function consumer(name: string) {
  await mkdir(file(name));
  const manifest = file(name + "/jr.yaml");
  const svc = resolve(import.meta.dirname, "../../plugins/just-run/service/jr.yaml");
  await writeFile(manifest, JSON.stringify({ plugins: { svc } }));
  const { registry } = await loadProject(manifest);
  return async (action: string, input: Json, signal?: AbortSignal) => {
    const tasks = expand({ defs: { base: { text: "outer" } }, run: { ["$svc." + action]: input } }, registry);
    const timeout = AbortSignal.timeout(8000);
    const [row] = await createRuntime(registry).run(tasks, name, signal ? AbortSignal.any([signal, timeout]) : timeout);
    return row.result;
  };
}

const first = await consumer("first");
const second = await consumer("second");
const address = await loopback();
const auth = { tokenEnv: "JR_TEST_USER", adminTokenEnv: "JR_TEST_ADMIN" };
process.env[auth.tokenEnv] = randomUUID();
process.env[auth.adminTokenEnv] = randomUUID();
const config = file("service.yaml");
await writeFile(config, JSON.stringify({
  listen: address, state: "state.json", log: "service.log", auth,
  init: { limits: { cpu: 1 }, plugins: {
    echo: { module: "./echo.mjs", slots: ["/from"], opaque: ["/payload"] },
    held: { module: "./echo.mjs", uses: { cpu: 1 } },
  } },
}));
await writeFile(file("echo.mjs"), `
  import { appendFileSync } from "node:fs";
  export default async (input, ctx) => {
    appendFileSync(new URL("calls", import.meta.url), input.text + ";");
    if (input.text === "failed") ctx.fail("已失败");
    if (input.text === "unconfirmed") {
      await ctx.save({ ticket: 1 });
      throw new Error("回执中断");
    }
    return input;
  };
`);

const service = await serve(config);
try {
  const user = { config, tokenEnv: auth.tokenEnv };
  const probe = await fetch("http://" + address + "/health", { signal: AbortSignal.timeout(5000) });
  await probe.body?.cancel();
  assert.equal(probe.status, 401);
  assert.equal(probe.headers.get("x-just-run-instance"), service.instance);
  const stale = await fetch("http://" + address + "/jobs/stale", {
    method: "PUT", body: JSON.stringify({ run: { $held: { text: "wrong" } } }), signal: AbortSignal.timeout(5000),
    headers: { Authorization: "Bearer " + process.env[user.tokenEnv], "Content-Type": "application/json",
      "X-Just-Run-Instance": randomUUID() },
  });
  await stale.body?.cancel();
  assert.equal(stale.status, 412);
  assert.equal(stale.headers.get("x-just-run-instance"), service.instance);
  // 旧客户端会校验整张表，不能把带新字段的声明混进普通数组映射。
  const legacySlots = await fetch("http://" + address + "/slots", {
    headers: { Authorization: "Bearer " + process.env[user.tokenEnv] }, signal: AbortSignal.timeout(5000),
  });
  const slots: unknown = await legacySlots.json();
  assert.equal(legacySlots.status, 200);
  assert.deepEqual(slots, { held: [] });
  const job = { ...user, id: "sample-1" };
  const sample = { ...job, request: { run: { $echo: { text: "hello" } } } };
  const done = await first("request", { ...sample, wait: true });
  assert.partialDeepStrictEqual(done, {
    id: job.id, status: "done", items: [{ status: "done", result: { text: "hello" } }],
  });
  assert.deepEqual(await second("query", job), done);
  assert.deepEqual(await first("request", sample), done);
  await assert.rejects(first("request", { ...job, request: { run: { $echo: { text: "other" } } } }),
    { id: job.id, submission: "rejected", statusCode: 409, message: /sample-1.*409/ });
  await assert.rejects(second("query", { config, id: job.id }), { id: job.id, statusCode: 401, message: /sample-1.*401/ });

  const legacy = await second("status", job);
  assert(object(legacy) && typeof legacy.stdout === "string");
  assert.deepEqual(JSON.parse(legacy.stdout), done);
  assert.partialDeepStrictEqual(legacy, { stderr: "", exitCode: 0 });
  const missing = await second("wait", { ...user, id: "missing" });
  assert(object(missing) && typeof missing.stderr === "string");
  assert.match(missing.stderr, /404/);
  assert.partialDeepStrictEqual(missing, { stdout: "", exitCode: 1 });

  await assert.rejects(second("query", sample), /request.*schema/);
  await assert.rejects(first("request", { ...sample, start: true }), /start.*schema/);
  await assert.rejects(first("request", { ...job, request: "input.yaml" }), /request.*schema/);
  await assert.rejects(first("request", { ...job, request: { ...sample.request, scheduler: { connect: address } } }),
    /sample-1.*scheduler/);
  await assert.rejects(first("request", { ...job, request: { run: { $echo: { from: { $file: "calls" } } } } }),
    /--inputs.*授权/);
  const admin = await connect({ config, tokenEnv: auth.adminTokenEnv });
  await admin.manage("pause-limit", { name: "cpu" });
  assert.partialDeepStrictEqual(await admin.list(), { total: 1, items: [{ id: job.id }] });
  assert.equal(await readFile(file("calls"), "utf8"), "hello;");
  console.log("两个项目共享原回执、同号重放与冲突、授权和旧命令动作通过");

  const queued = { ...user, id: "queued" };
  const held = { run: { $held: { text: "later" } } };
  assert.partialDeepStrictEqual(await first("request", { ...queued, request: held }),
    { id: queued.id, status: "queued", items: [{ status: "queued" }] });
  await admin.control(queued.id, "pause");
  assert.partialDeepStrictEqual(await second("query", { ...queued, wait: true }),
    { id: queued.id, status: "paused", items: [{ status: "paused" }] });
  await admin.control(queued.id, "resume");
  await admin.control(queued.id, "stop");
  assert.partialDeepStrictEqual(await second("query", { ...queued, wait: true }),
    { id: queued.id, status: "cancelled", items: [{ status: "cancelled" }] });

  // PUT 由真实服务受理。首次等待断线，第二次由调用方主动中止，随后仍能按原号续查。
  let interrupted = false;
  const submissions: string[] = [];
  const controls: string[] = [];
  let droppedStatus: number | undefined;
  let slotQueries = 0;
  let badSlots: { status: number; body: Json } | undefined;
  const headers = { "X-Just-Run": "1", "X-Just-Run-Instance": service.instance };
  const stop = new AbortController();
  let wrongInstance = false;
  await using relay = createServer((req, res) => {
    wrongInstance ||= !!req.headers.authorization && req.headers["x-just-run-instance"] !== service.instance;
    if (req.url === "/slots") slotQueries++;
    if (req.url === "/slots" && badSlots) {
      res.writeHead(badSlots.status, headers);
      return res.end(JSON.stringify(badSlots.body));
    }
    if (req.method === "PUT" && req.url?.startsWith("/jobs/")) submissions.push(req.url);
    if (req.method === "PUT" && req.url?.startsWith("/controls/")) controls.push(req.url);
    if (req.method === "GET" && req.url === "/jobs/rejoin") {
      if (!interrupted) {
        interrupted = true;
        return req.socket.destroy();
      }
      stop.abort();
    }
    if (req.method === "PUT" && req.url === "/jobs/mismatch") {
      res.writeHead(200, headers);
      return res.end(JSON.stringify(done));
    }
    if (req.url === "/jobs/incomplete") {
      res.writeHead(200, headers);
      return res.end(JSON.stringify({ id: "incomplete", submissionId: "new", status: "done",
        items: [{ id: "first", taskId: "task", executionId: "execution", status: "done" }] }));
    }
    if (req.url === "/jobs/foreign") {
      res.writeHead(200, { ...headers, "X-Just-Run-Instance": randomUUID() });
      return res.end(JSON.stringify({ id: "foreign", status: "done", items: [{ id: "default", status: "done", result: 5 }] }));
    }
    if (req.url === "/jobs/malformed") {
      res.writeHead(502, headers);
      return res.end("not JSON");
    }
    if (req.url === "/jobs/duplicate") {
      res.writeHead(200, headers);
      return res.end('{"id":"another","\\u0069d":"duplicate","status":"done","items":[{"id":"default","status":"done","result":5}]}');
    }
    if (req.url === "/jobs/bad-conflict") {
      req.resume();
      res.writeHead(409, headers);
      return res.end('{"error":false}');
    }
    // 同号、同内容、合法回执，唯独实际提交方式不同。
    const path = req.method === "PUT" && req.url === "/jobs/changed-mode" ? req.url + "/held" : req.url;
    const upstream = request("http://" + address + path, {
      method: req.method, headers: req.headers, signal: AbortSignal.timeout(5000),
    }, reply => {
      if (req.method === "PUT" && req.url === "/controls/retry") {
        droppedStatus = reply.statusCode;
        reply.resume();
        return res.destroy();
      }
      res.writeHead(reply.statusCode!, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const rejoin = { connect: await listen(relay), tokenEnv: user.tokenEnv, id: "rejoin", wait: true };
  await assert.rejects(first("request", { ...rejoin, request: held }), { id: rejoin.id, message: /rejoin.*连接/ });
  assert(interrupted);
  assert(!stop.signal.aborted);
  await assert.rejects(first("query", rejoin, stop.signal), { id: rejoin.id, message: /rejoin.*已停止等待/ });
  assert(stop.signal.aborted);
  assert.partialDeepStrictEqual(await admin.query(rejoin.id), { id: rejoin.id, status: "queued" });
  await admin.manage("resume-limit", { name: "cpu" });
  assert.partialDeepStrictEqual(await second("query", rejoin),
    { id: rejoin.id, status: "done", items: [{ result: { text: "later" } }] });
  assert.deepEqual(submissions, ["/jobs/rejoin"]);
  assert.partialDeepStrictEqual(await admin.list(), { total: 3, items: [{ id: rejoin.id, status: "done" }] });
  assert.equal(await readFile(file("calls"), "utf8"), "hello;later;");
  await assert.rejects(first("request", { ...rejoin, id: "mismatch", request: held }),
    { id: "mismatch", submission: "unknown", statusCode: 200, message: /mismatch.*回执/ });
  await assert.rejects(second("query", { ...rejoin, id: "incomplete" }),
    { id: "incomplete", statusCode: 200, message: /incomplete.*回执/ });
  await assert.rejects(second("query", { ...rejoin, id: "foreign" }),
    { id: "foreign", statusCode: 200, message: /实例身份/ });
  await assert.rejects(second("query", { ...rejoin, id: "malformed" }),
    { id: "malformed", statusCode: 502, message: /malformed.*502/ });
  assert.equal(slotQueries, 0, "普通提交与续查不需要整份槽位表");
  const local = { tasks: [{ id: "local", run: { $echo: { from: { $file: "calls" } } } }] };
  for (const status of [200, 202]) {
    badSlots = { status, body: status === 200 ? { echo: 42 } : null };
    await assert.rejects(first("request", { ...rejoin, id: "bad-slots", request: local }),
      { id: "bad-slots", submission: "rejected", statusCode: status, message: /槽/ });
  }
  badSlots = undefined;
  assert.deepEqual(submissions, ["/jobs/rejoin", "/jobs/mismatch"], "受理不明不重发，槽表无效不提交");
  await assert.rejects(second("query", { ...rejoin, id: "duplicate" }), { id: "duplicate", statusCode: 200, message: /JSON/ });
  await assert.rejects(first("request", { ...rejoin, id: "bad-conflict", request: held }),
    { id: "bad-conflict", submission: "unknown", statusCode: 409 });
  assert.equal(submissions.filter(url => url === "/jobs/bad-conflict").length, 1);

  let probes = 0;
  let authorized = false;
  await using invalid = createServer((req, res) => {
    probes++;
    authorized ||= !!req.headers.authorization;
    res.writeHead(401, headers);
    res.end('{"error":"wrong","error":"unauthorized"}');
  });
  await assert.rejects(connect({ connect: await listen(invalid), tokenEnv: user.tokenEnv }), /JSON/);
  assert(!authorized, "畸形探活不能取得授权");
  assert.equal(probes, 1);

  // 旧 v1 没有实例头，只能在同一连接中比对探活正文；换实例后不能取得同号结果。
  let legacyId = service.instance;
  let reads = 0;
  let disconnect = false;
  let leaked = false;
  const legacyReceipt = { id: job.id, status: "done", items: [{ id: "default", status: "done", result: 5 }] };
  await using legacyServer = createServer((req, res) => {
    res.setHeader("X-Just-Run", "1");
    if (disconnect) leaked ||= !!req.headers.authorization;
    if (!req.headers.authorization) {
      if (disconnect) res.setHeader("Connection", "close");
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: "需要授权" }));
    }
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: legacyId, admin: true }));
    }
    reads++;
    res.end(JSON.stringify(legacyReceipt));
  });
  const old = await connect({ connect: await listen(legacyServer), tokenEnv: user.tokenEnv });
  await assert.rejects(old.queryExecutions(["a"]), /executionControl/);
  await assert.rejects(old.queryControl("op"), /executionControl/);
  assert.deepEqual(await old.query(job.id), legacyReceipt);
  legacyId = randomUUID();
  await assert.rejects(old.query(job.id), /身份/);
  assert.equal(reads, 1);
  disconnect = true;
  await assert.rejects(old.query(job.id), /连接/);
  assert(!leaked, "匿名探活后断连，不能在新连接上直接发送授权");

  // 外层也有 defs.base；只有服务知道 /from 是槽，合并两次调用时应整体替换。
  const scoped = await first("request", { ...user, id: "scope", wait: true, request: {
    defs: { base: { text: "inner" } },
    tasks: [
      { id: "ref", run: { $echo: { $ref: "#/defs/base" } } },
      { id: "merge", run: { $echo: { text: "slot", from: { $merge: [
        { $held: {} }, { $echo: { text: "last" } },
      ] } } } },
      // 子动作的 /payload 仍是数据，而未声明的同名 request 字段仍应展开。
      { id: "nested", run: { $echo: { text: "nested", from: { $echo: {
        payload: { $ref: "#/not-here" }, request: { $ref: "#/defs/base" },
      } } } } },
    ],
  } });
  assert(object(scoped) && scoped.status === "done" && Array.isArray(scoped.items));
  assert.deepEqual(scoped.items.map(item => {
    assert(object(item));
    return { id: item.id, result: item.result };
  }), [
    { id: "ref", result: { text: "inner" } },
    { id: "merge", result: { text: "slot", from: { $echo: { text: "last" } } } },
    { id: "nested", result: { text: "nested", from: { $echo: {
      payload: { $ref: "#/not-here" }, request: { text: "inner" },
    } } } },
  ]);

  for (const status of ["failed", "unconfirmed"]) {
    const request = { run: { $echo: { text: status } } };
    await first("request", { ...user, id: status, request });
    assert.partialDeepStrictEqual(await second("query", { ...user, id: status, wait: true }),
      { id: status, status, items: [{ status }] });
  }
  assert.partialDeepStrictEqual(await admin.list(), { total: 6 });
  const calls = (await readFile(file("calls"), "utf8")).split(";").filter(Boolean);
  assert.deepEqual(calls.toSorted(), ["hello", "later", "inner", "slot", "nested", "failed", "unconfirmed"].sort());
  console.log("内外引用与槽位合并、立即回执、暂停、取消、断线和中止等待后续查、协议错误、失败与受理不明通过");

  const client = await connect({ connect: rejoin.connect, tokenEnv: user.tokenEnv });
  const batchId = "changed-mode";
  await assert.rejects(client.submit(batchId, held),
    { id: batchId, statusCode: 200, submission: "unknown", message: /提交方式/ });
  const { submissionId, activation } = await admin.query(batchId);
  assert(typeof submissionId === "string");
  assert.deepEqual(activation, { status: "held" });

  // 调用方可在请求发出后复用参数对象；回执必须核对本次发送的接管身份。
  const intent = { batchId, submissionId };
  const activating = admin.manage("activate", intent);
  intent.submissionId = "next";
  assert.partialDeepStrictEqual(await activating, { id: batchId, submissionId, activation: { status: "active" } });
  assert.equal((await admin.wait(batchId, AbortSignal.timeout(5000))).status, "done");
  console.log("提交方式不符按受理不明处理，激活按发送时的接管身份核对");

  assert(object(done) && Array.isArray(done.items) && object(done.items[0]));
  const { executionId, taskId } = done.items[0];
  assert(typeof taskId === "string" && typeof executionId === "string");
  const input = { id: "retry", op: "rerun", executionIds: [executionId] };
  await assert.rejects(second("controlExecutions", { ...input, connect: rejoin.connect, tokenEnv: user.tokenEnv }),
    { id: input.id, submission: "unknown" });
  assert.equal(droppedStatus, 200, "必须在服务受理后丢回执");
  assert.deepEqual(controls, ["/controls/retry"], "受理不明不能自动重发");
  const retry = await first("queryControl", { ...user, id: input.id });
  assert(object(retry) && Array.isArray(retry.items) && retry.items.length === 1 && object(retry.items[0]));
  assert.partialDeepStrictEqual(retry, { id: input.id, op: input.op });
  const next = retry.items[0];
  assert.equal(next.taskId, taskId);
  assert.notEqual(next.executionId, executionId);
  assert(typeof next.executionId === "string" && typeof next.batchId === "string");
  const rerun = await admin.wait(next.batchId, AbortSignal.timeout(5000));
  assert.partialDeepStrictEqual(rerun, {
    status: "done", items: [{ executionId: next.executionId, taskId, result: { text: "hello" } }],
  });
  assert.partialDeepStrictEqual(await second("controlExecutions", { ...user, ...input }), {
    id: input.id, op: input.op, items: [{ executionId: next.executionId, status: "done" }],
  });
  const selected = await first("queryExecutions", { ...user, executionIds: [next.executionId, executionId] });
  assert(object(selected) && Array.isArray(selected.items) && selected.items.length === 2);
  assert.partialDeepStrictEqual(selected.items[0], {
    executionId: next.executionId, batchId: next.batchId, submissionId: rerun.submissionId, taskId, status: "done",
  });
  assert.partialDeepStrictEqual(selected.items[1], {
    executionId, batchId: job.id, submissionId: done.submissionId, taskId, status: "done",
  });
  await assert.rejects(second("controlExecutions", { ...user, ...input, op: "stop" }),
    { id: input.id, submission: "rejected", statusCode: 409 });
  assert(!wrongInstance, "每次发送授权时必须携带原服务的实例号");
  assert.equal(await readFile(file("calls"), "utf8"), calls.join(";") + ";later;hello;",
    "激活后执行一次，操作重放和冲突不能多执行");
  console.log("跨项目重跑保留任务身份、按操作号和执行引用续查、重放与冲突通过");
} finally {
  await service.close();
  await service.closed;
}
