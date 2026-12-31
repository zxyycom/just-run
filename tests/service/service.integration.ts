// node tests/service/service.integration.ts [构建目录/just-run.min.mjs]；只对临时目录和回环端口做合成验收。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { asJson } from "../../plugins/contracts/json.ts";
import { connect, openClient } from "../../plugins/service/client.ts";
import { object } from "../../plugins/contracts/model.ts";
import { checkedOutput } from "./child-output.ts";
import { listen as listenOnLoopback } from "../support/loopback.ts";

const dir = await mkdtemp(join(tmpdir(), "just-run-"));
const file = (name: string) => join(dir, name);
process.env.JR_HOME = file("jr-home");
const artifact = process.argv[2];
const entry = artifact ? file("renamed.mjs") : sourceLauncher;
const run = promisify(execFile);
async function cli(...args: string[]): Promise<unknown> {
  const { stdout } = await checkedOutput(run(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd: dir, timeout: 25_000, windowsHide: true,
    env: { SYSTEMROOT: process.env.SYSTEMROOT, TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir,
      JR_HOME: file("jr-home"), JR_INVOKED_AS: "global-jr",
      [auth.tokenEnv]: userToken, [auth.adminTokenEnv]: adminToken },
  }), userToken, adminToken);
  return JSON.parse(stdout);
}

function positions(view: unknown) {
  assert(object(view) && object(view.queue));
  const { revision, entries } = view.queue;
  assert(typeof revision === "number" && Array.isArray(entries));
  const refs = entries.map((row: unknown) => {
    assert(object(row) && object(row.ref));
    return row.ref;
  });
  return { revision, refs };
}

function firstResult(view: unknown) {
  assert(object(view) && Array.isArray(view.items));
  const first: unknown = view.items[0];
  assert(object(first));
  return first.result;
}

function executionRows(view: unknown) {
  assert(object(view) && Array.isArray(view.items));
  return view.items.map((row: unknown) => {
    assert(object(row));
    const { batchId, submissionId, executionId, status } = row;
    return { batchId, submissionId, executionId, status };
  });
}

const probes: string[] = [];
let simulateBreak = false;
let capabilities: { queueVersion: number; executionControl?: number } = { queueVersion: 2 };
const interrupted: string[] = [];
// 已收到的内容本身是合法 JSON，摘要也匹配，不能靠解析或摘要失败掩盖断流。
const partialBody = "{}";
const foreign = createServer((req, res) => {
  if (!simulateBreak) {
    probes.push(req.url!);
    return res.end("{}");
  }
  res.setHeader("X-Just-Run", "1");
  if (req.url === "/health") {
    return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "test", admin: false, ...capabilities }));
  }
  interrupted.push(req.url!);
  // 响应已开始，连接提前关闭，声明长度大于已有字节。
  res.writeHead(200, { "Content-Length": 256, Connection: "close" });
  res.end(partialBody);
});
const listen = await listenOnLoopback(foreign);
const auth = { tokenEnv: "JR_WORKFLOW_USER", adminTokenEnv: "JR_WORKFLOW_ADMIN" };
const userToken = process.env[auth.tokenEnv] = randomUUID();
const adminToken = process.env[auth.adminTokenEnv] = randomUUID();
const admin = { connect: listen, tokenEnv: auth.adminTokenEnv };
const user = { connect: listen, tokenEnv: auth.tokenEnv };
const config = {
  listen, auth, state: "state.json", log: "access.log",
  init: { limits: { cpu: 1 }, plugins: {
    count: { module: "./count.mjs", version: "1", uses: { cpu: 1 } },
    echo: { module: "./count.mjs#echo", slots: ["/from"] },
  } },
  catalog: { next: { module: "./count.mjs#next", version: "2", uses: { cpu: 1 } } },
};
const save = () => writeFile(file("service.json"), JSON.stringify(config));
const local = ["--config", "service.json", "--token-env", auth.adminTokenEnv];
const start = () => cli("service", "health", ...local, "--start");
const startup = () => connect({ config: file("service.json"), tokenEnv: admin.tokenEnv });
try {
  if (artifact) await copyFile(resolve(artifact), entry);
  // 显式全局调用不能误用工作目录里的同名命令，自动启动也不能经由它。
  await writeFile(file("jr.yaml"), "exports: {cli: {serve: ./missing.mjs, service: ./missing.mjs}}");
  await copyFile(new URL("../support/service.mjs", import.meta.url), file("count.mjs"));
  await writeFile(file("local.yaml"), "plugins: {count: ./count.mjs}");
  await save();
  assert.deepEqual(await cli("run", "--config", "local.yaml", "count", "hello"), [{ id: "default", result: 5 }]);
  // 端口尚被占用，非法分页和提交号必须先于连接或启动报错。
  await assert.rejects(cli("batch", "--connect", listen, "list", "1e2"),
    { code: 1, stdout: "", stderr: /offset 分页参数无效/ });
  await assert.rejects(cli("batch", "list", "0", "101", "--config", "service.json", "--start"),
    { code: 1, stdout: "", stderr: /limit 分页参数无效/ });
  await assert.rejects(cli("batch", "events", "bad", "--config", "service.json", "--start"),
    { code: 1, stdout: "", stderr: /游标/ });
  await assert.rejects(cli("batch", "status", "bad/id", "--config", "service.json", "--start"),
    { code: 1, stdout: "", stderr: /提交号/ });
  await assert.rejects(cli("execution", "control", "pause-1", "pause", "x", "x", "--config", "service.json", "--start"),
    { code: 1, stdout: "", stderr: /executionIds/ });
  assert.equal(probes.length, 0, "非法分页、提交号或重复执行引用不得探测服务");
  await assert.rejects(start(), { code: 1, stdout: "", stderr: /端口冲突/ });
  assert(probes.includes("/health"), "健康检查应命中占位服务");
  simulateBreak = true;
  const broken = await openClient({ connect: listen, signal: AbortSignal.timeout(5000) });
  const partial = hash("sha256", partialBody);
  await assert.rejects(broken.download(partial, file("partial.bin")));
  await assert.rejects(broken.query("one"), /未返回有效 JSON/);
  await assert.rejects(broken.controlExecutions({ id: "op", op: "pause", executionIds: ["a", "b"] }),
    { id: "op", submission: "rejected", message: /executionControl/ });
  const hold = {
    batchId: "one", submissionId: "original", revision: 1, hold: { executionIds: ["a"], until: ["b"] },
  };
  await assert.rejects(broken.manage("activate", hold), /executionControl/);
  capabilities = { executionControl: 1, queueVersion: 1 };
  const oldQueue = await openClient({ connect: listen, signal: AbortSignal.timeout(5000) });
  await assert.rejects(oldQueue.manage("activate", hold), /queueVersion/);
  const ref = (id: string) => ({ kind: "start", batchId: "one", submissionId: "original", id, key: id });
  await assert.rejects(oldQueue.manage("reorder", {
    queueVersion: 2, revision: 1, move: [{ target: ref("b"), before: ref("a") }],
  }), /queueVersion/);
  assert.deepEqual(interrupted, ["/blobs/" + partial, "/jobs/one"]);
  assert.deepEqual((await readdir(dir)).filter(name => name.startsWith("partial.bin")), []);
  await foreign[Symbol.asyncDispose]();
  await assert.rejects(startup(), { refused: true });
  await assert.rejects(cli("service", "--start", "shutdown", ...local), { code: 2, stdout: "", stderr: /--start/ });
  await assert.rejects(cli("batch", "submit", "--config", "service.json", "--id", "offline", "count", "offline"),
    { code: 1, stdout: "", stderr: /连接被拒绝/ });
  assert.equal(await readFile(file("calls"), "utf8"), "hello;", "托管断连不能改投本地");
  await assert.rejects(readFile(file("state.json")), { code: "ENOENT" });

  // 失败时也等另一个 CLI 退出，再关闭本轮服务并回收它的工作目录。
  const [a, b] = (await Promise.allSettled([start(), start()])).map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  assert(object(a) && object(b) && typeof a.instance === "string" && a.instance === b.instance);
  await assert.rejects(connect({ connect: listen }), { statusCode: 401 });
  const client = await connect(user);
  const manager = await connect(admin);
  const capability = await manager.manage("inspect");
  assert(object(capability) && object(capability.queue));
  assert.equal(capability.queueVersion, 2);
  assert.equal(manager.health.queueVersion, 2);
  assert.equal(client.health.executionControl, 1);
  assert.deepEqual(capability.queue.entries, []);
  await manager.manage("pause-limit", { name: "cpu" });
  await assert.rejects(client.manage("resume-limit", { name: "cpu" }), { statusCode: 403 });
  await assert.rejects(client.manage("set-limit", { name: "cpu", value: 2 }), { statusCode: 403 });
  await assert.rejects(client.shutdown(), { statusCode: 403 });
  const forbidden = { run: { $count: "x" }, plugins: { x: "./x.mjs" } };
  await assert.rejects(client.submit("bad", forbidden), (error: unknown) =>
    error instanceof Error && !("statusCode" in error) && /\/plugins.*未知字段/.test(error.message));
  // 客户端会在发送前拒绝未知字段，另从回环 HTTP 入口核对服务端自己的校验。
  const refused = await fetch("http://" + listen + "/jobs/bad", {
    method: "PUT", body: JSON.stringify(forbidden),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + userToken },
    redirect: "error", signal: AbortSignal.timeout(5000),
  });
  const diagnostic: unknown = await refused.json();
  assert.equal(refused.status, 400);
  assert(object(diagnostic) && typeof diagnostic.error === "string");
  assert.match(diagnostic.error, /\/plugins.*未知字段/);
  await assert.rejects(client.query("bad"), { statusCode: 404 });
  console.log("本地直调、端口冲突、只连接、并发首次启动与越权拒绝通过");

  const request = { run: { $count: "hello" } };
  const flags = ["--connect", listen, "--token-env", user.tokenEnv];
  const accepted = await cli("batch", "submit", ...flags, "--id", "one", "count", "hello");
  assert(object(accepted) && typeof accepted.submissionId === "string");
  assert.equal(accepted.id, "one");
  assert.partialDeepStrictEqual(await cli("batch", "list", ...flags),
    { total: 1, items: [{ id: "one", status: "queued" }] }, "list 应查询已接管的批次");
  const page = await cli("batch", "list", "1", "100", ...flags);
  assert(object(page));
  assert.partialDeepStrictEqual(page, { offset: 1, limit: 100, total: 1 });
  assert.deepEqual(page.items, [], "跳过唯一批次后不应重复返回第一页");
  assert.partialDeepStrictEqual(await client.submit("one", request),
    { id: "one", submissionId: accepted.submissionId, status: "queued" });
  await assert.rejects(client.submit("one", { run: { $count: "changed" } }), { statusCode: 409 });
  const another = await client.submit("another", request);
  assert(Array.isArray(accepted.items) && object(accepted.items[0]));
  const one = { batchId: "one", submissionId: accepted.submissionId, executionId: accepted.items[0].executionId };
  const second = { batchId: "another", submissionId: another.submissionId, executionId: another.items[0].executionId };
  assert(typeof one.executionId === "string" && typeof second.executionId === "string" && typeof second.submissionId === "string");
  const pause = await cli("execution", "control", "pause-1", "pause", second.executionId, one.executionId, ...flags);
  const frozen = { ...second, status: "paused" };
  assert.partialDeepStrictEqual(pause, { id: "pause-1", op: "pause" });
  assert.deepEqual(executionRows(pause), [frozen, { ...one, status: "paused" }]);
  await client.controlExecutions({ id: "resume-1", op: "resume", executionIds: [one.executionId] });
  const current = await cli("execution", "status", "pause-1", ...flags);
  const resumed = { ...one, status: "queued" };
  assert.partialDeepStrictEqual(current, { id: "pause-1", op: "pause" });
  assert.deepEqual(executionRows(current), [frozen, resumed]);
  const selected = await cli("execution", "query", one.executionId, second.executionId, ...flags);
  assert.deepEqual(executionRows(selected), [resumed, frozen]);
  await client.controlExecutions({ id: "stop-1", op: "stop", executionIds: [second.executionId] });
  console.log("跨提交控制、单项恢复、按原号续查与按指定顺序查询执行通过");
  await cli("batch", "pause", ...flags, "one");
  assert.partialDeepStrictEqual(await cli("batch", "status", ...flags, "one"), { status: "paused" });
  await manager.manage("register", { name: "count", alias: "next" });
  await cli("service", ...local, "manage", "resume-limit", JSON.stringify({ name: "cpu" }));
  await cli("batch", "resume", ...flags, "one");
  const done = await cli("batch", "wait", ...flags, "one");
  assert.partialDeepStrictEqual(done, { id: "one", status: "done", items: [{ version: "1", result: 5 }] });
  assert.equal(await readFile(file("calls"), "utf8"), "hello;hello;", "一次本地、一次托管，重传不能多执行");
  const plan = { run: { $count: "later" } };
  const tail = await cli("batch", "events", ...flags);
  assert(object(tail) && typeof tail.cursor === "string");
  assert.deepEqual(await cli("batch", "list", "--at", tail.cursor, ...flags), await client.list());
  const held = await client.submitHeld("later", plan);
  assert(typeof held.submissionId === "string");
  assert.partialDeepStrictEqual(held, { status: "paused", activation: { status: "held" } });
  assert.deepEqual(await cli("batch", "submit", ...flags, "--held", "--id", "later", "count", "later"), held);
  const activation = { batchId: "later", submissionId: held.submissionId };
  await assert.rejects(client.manage("activate", activation), { statusCode: 403 });
  await assert.rejects(client.submit("later", plan), { statusCode: 409 });
  const other = await manager.submitHeld("other", request);
  const { revision, refs: [later, target] } = positions(await cli("service", ...local, "manage", "inspect"));
  assert.equal(later.submissionId, held.submissionId);
  assert.equal(target.submissionId, other.submissionId);
  const change = asJson({ queueVersion: 2, revision, move: [{ target, before: later }] }, "reorder");
  await assert.rejects(client.manage("reorder", change), { statusCode: 403 });
  const moved = await cli("service", ...local, "manage", "reorder", JSON.stringify(change));
  assert.deepEqual(positions(moved).refs, [target, later]);
  await assert.rejects(manager.manage("reorder", change), { statusCode: 409 });
  await manager.control("other", "stop");
  await manager.control("other", "cleanup");
  const begin = await cli("batch", "events", tail.cursor, "--limit", "1", ...flags);
  assert(object(begin) && typeof begin.cursor === "string" && typeof begin.until === "string");
  assert.deepEqual(begin.items, (await client.batchEvents({ after: tail.cursor })).items.slice(0, 1));
  assert.notEqual(begin.cursor, begin.until);
  assert.deepEqual(await cli("service", "shutdown", ...local), { closed: true });

  await rename(file("state.json"), file("moved.json"));
  const fresh = await start();
  assert(object(fresh) && typeof fresh.instance === "string" && fresh.instance !== a.instance);
  await assert.rejects((await startup()).query("one"), { statusCode: 404 });
  await assert.rejects(cli("batch", "events", begin.cursor, ...flags), { code: 1, stdout: "", stderr: /410.*重新取尾/ });
  await (await startup()).shutdown();
  config.state = "moved.json";
  await save();
  await start();
  const restored = await startup();
  assert.deepEqual(await restored.control("later", "resume"), held);
  await assert.rejects(restored.manage("activate", { ...activation, submissionId: "wrong" }), { statusCode: 409 });
  assert.equal(await readFile(file("calls"), "utf8"), "hello;hello;", "待激活、普通恢复和错误身份均不得外发");
  assert.partialDeepStrictEqual(await restored.manage("activate", activation), { activation: { status: "active" } });
  const completed = await restored.wait("later", AbortSignal.timeout(5000));
  assert.partialDeepStrictEqual(completed, { status: "done", items: [{ result: 105 }] });
  assert.deepEqual(await restored.manage("activate", activation), completed);
  assert.deepEqual(await restored.submitHeld("later", plan), completed);
  const rest = await cli("batch", "events", begin.cursor, "--until", begin.until, ...flags);
  assert(object(rest) && rest.cursor === begin.until);
  const events = await restored.batchEvents({ after: tail.cursor });
  assert.deepEqual(rest.items, events.items.slice(1, 4));
  assert.deepEqual(events.items.map(row => [row.kind, row.submissionId]), [
    ["accepted", held.submissionId], ["accepted", other.submissionId], ["settled", other.submissionId],
    ["removed", other.submissionId], ["activated", held.submissionId], ["settled", held.submissionId],
  ]);
  console.log("批次事件按原状态跨进程续页，异源游标拒绝，重放无重复通过");
  assert.partialDeepStrictEqual(await restored.query("one"),
    { id: "one", status: "done", items: [{ id: "default", version: "1", result: 5 }] });
  await restored.submit("two", request);
  const next = await cli("batch", "wait", ...flags, "two");
  assert.partialDeepStrictEqual(next, { id: "two", status: "done", items: [{ version: "2", result: 105 }] });
  assert.equal(await readFile(file("calls"), "utf8"), "hello;hello;later;hello;", "激活与重放共一次，另批一次");
  console.log("同号重放及冲突、暂停恢复、冻结版本、状态迁移、注册与调额恢复通过");

  // 每四字节写入自身偏移，区分整块重复或错序；末尾单留一个 0xff 检查短尾。
  const bytes = Buffer.alloc(256 * 1024 + 1, 0xff);
  for (let i = 0; i + 4 <= bytes.length; i += 4) bytes.writeUInt32LE(i, i);
  const digest = hash("sha256", bytes);
  await writeFile(file("sample.bin"), bytes);
  const literal = { $file: "literal-only" };
  await writeFile(file("literal.json"), JSON.stringify({ run: { $echo: { literal } } }));
  await cli("batch", "submit", ...flags, "--id", "plain", "literal.json");
  assert.deepEqual(firstResult(await cli("batch", "wait", ...flags, "plain")), literal);
  await writeFile(file("request.json"), JSON.stringify({
    scheduler: { connect: listen },
    defs: { source: { $file: file("sample.bin") } },
    run: { $echo: { from: { $ref: "#/defs/source" }, literal } },
  }));
  const submit = ["batch", "submit", ...flags, "--id", "echo", "request.json"];
  await assert.rejects(cli("batch", "submit", "request.json", "--inputs"),
    { code: 1, stdout: "", stderr: /--connect.*同一个入口/ });
  await assert.rejects(cli(...submit), { code: 1, stdout: "", stderr: /--inputs.*授权/ });
  await assert.rejects(restored.query("echo"), { statusCode: 404 });
  await assert.rejects(readFile(file("blobs/" + digest)), { code: "ENOENT" });
  await cli(...submit, "--inputs");
  const receipt = await cli("batch", "wait", ...flags, "echo");
  assert.deepEqual(firstResult(receipt), { sha256: digest, size: bytes.length });
  // 在线主文件可能早于上传批次。先确认读到了本次提交，再检查主文件和全部增量。
  const journal = file(config.state + ".journal");
  const files = [file(config.state), ...(await readdir(journal)).map(name => join(journal, name))];
  const saved = await Promise.all(files.map(path => readFile(path, "utf8")));
  assert(saved.some(text => text.includes(digest)), "清理前应已保存上传内容的摘要");
  assert(!saved.some(text => text.includes("sample.bin")), "清理前的快照和增量不能保存本地路径");
  await assert.rejects(cli("batch", "cleanup", ...flags, "echo", "default"), { code: 2, stdout: "", stderr: /cleanup <id>/ });
  await assert.rejects(restored.control("echo", "cleanup", "default"), { statusCode: 400, message: /清理须指定整批/ });
  await assert.rejects((await connect(user)).control("echo", "cleanup"), { statusCode: 403 });
  assert.equal((await restored.query("echo")).status, "done");
  await cli("batch", "cleanup", ...local, "echo");
  await assert.rejects(restored.query("echo"), { statusCode: 404 });
  await cli("service", "fetch", ...flags, digest, "copy.bin");
  assert((await readFile(file("copy.bin"))).equals(bytes));
  await writeFile(file("occupied.bin"), "keep", { flag: "wx" });
  await assert.rejects(restored.download(digest, file("occupied.bin")), { code: "EEXIST" });
  assert.equal(await readFile(file("occupied.bin"), "utf8"), "keep");
  await restored.shutdown();
  for (const path of ["access.log", "moved.json"]) {
    const text = await readFile(file(path), "utf8");
    assert(!text.includes(userToken) && !text.includes(adminToken));
    assert(!text.includes("sample.bin"));
  }
  config.state = "broken.json";
  await writeFile(file(config.state), "{");
  await save();
  await assert.rejects(start(), { code: 1, stdout: "", stderr: /broken\.json.*状态读取失败/ });
  assert.equal(await readFile(file(config.state), "utf8"), "{");
  console.log("槽外透传、槽内路径授权、断流无残件、摘要与拒绝覆盖、脱敏、损坏状态拒绝通过");
} finally {
  if (foreign.listening) await foreign[Symbol.asyncDispose]();
  const live = await connect(admin).catch((error: unknown) => {
    if (!object(error) || error.refused !== true) throw error;
  });
  if (live) {
    assert(live.health.admin, "清理时无法确认临时实例的管理权限");
    await live.shutdown();
  }
  // Windows 上刚关闭的子进程可能仍持有工作目录。
  await rm(dir, { recursive: true, force: true, maxRetries: 8 }).catch(error => {
    console.error("临时目录清理失败", error);
    process.exitCode = 1;
  });
}
