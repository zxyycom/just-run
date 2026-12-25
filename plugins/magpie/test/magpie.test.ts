import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as v from "valibot";
import { loadProject } from "../../project/loader.ts";
import { expand } from "../../dsl/request.ts";
import { createRuntime } from "../../../packages/runtime/core/runtime.ts";
import { accounts, providers } from "../src/accounts.ts";
import native, { accountSchema, refresh } from "../src/native.ts";
import { commands } from "./cli.ts";
import { gateway, offline, override } from "./offline.ts";

const manifest = join(import.meta.dirname, "../jr.yaml");
const provider = "custom";
const active = { provider, on: true, pin: "route-first", label: "private" };
const request = {
  provider, path: "v1/infer", headers: { "ai-model-id": "test/item" }, body: { input: "sample-input" },
};
const response = { result: [1, null, "ok"] };
const success = () => Response.json(response);
const discovery = (port: number) => [port + " /api/hello", port + " /v1/magpie/accounts"];

test("查询只展示实际供应商、启用数和可选别名；刷新后别名不随顺序改变", async t => {
  const data = [
    active, { provider, on: false, pin: "route-off" }, { provider: "disabled", on: false, pin: "route-off" },
  ];
  const { dir, calls, posts } = await gateway(t, data, success);
  const { invoke, query } = await commands(manifest, "jr-magpie");
  assert.equal((await invoke("native")).exitCode, 2);
  assert.deepEqual(await query("status"), { port: 3425, name: "magpie" });
  assert.deepEqual(await query("models"), { port: 3425, models: [{ id: "sample/model" }] });
  calls.length = 0;
  const summary = await query("refresh");
  assert.equal(summary.port, 3425);
  assert.deepEqual(new Set(v.parse(v.array(v.unknown()), summary.providers)), new Set([
    { id: provider, enabled: 1 }, { id: "disabled", enabled: 0 },
  ]));
  assert.deepEqual(await query("providers"), summary);
  const list = await query("accounts", provider);
  const rows = v.parse(v.array(v.strictObject({
    provider: v.literal(provider), on: v.boolean(), account: v.nullable(v.string()),
  })), list.accounts);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => !row.on)?.account, null);
  const account = rows.find(row => row.on)?.account;
  assert.ok(account);
  assert.match(account, new RegExp(accountSchema.pattern));
  assert.doesNotMatch(JSON.stringify([summary, list]), /private|route-|"pin"/);
  assert.deepEqual(calls.splice(0), discovery(3425));

  data.unshift({ ...active, pin: "route-new" });
  assert.deepEqual(new Set((await refresh()).providers), new Set([
    { id: provider, enabled: 2 }, { id: "disabled", enabled: 0 },
  ]));
  await assert.rejects(native(request), /唯一/);
  await assert.rejects(native({ ...request, provider: "disabled", account }), /唯一/);
  assert.deepEqual(calls.splice(0), discovery(3425));
  assert.deepEqual(await native({ ...request, account }), response);
  assert.deepEqual(calls, ["3425 /api/hello", "3425 POST"]);
  assert.equal(posts[0].account, active.pin);
  const cache = await readFile(join(dir, "magpie.json"), "utf8");
  assert.doesNotMatch(cache, /private|route-off|Bearer|sample-input/);
});

test("无有效路由的启用账户仍列出并导致歧义；找不到供应商或别名时不能回退", async t => {
  const data = [
    active, { provider, on: true }, { provider, on: true, pin: 42 },
    { provider: "other", on: true, pin: "other-pin" },
  ];
  const { calls } = await gateway(t, data, success);
  const list = await accounts({ provider });
  assert.equal(list.accounts.length, 3);
  assert.ok(list.accounts.every(row => row.provider === provider && row.on));
  assert.equal(list.accounts.filter(row => row.account === null).length, 2);
  await assert.rejects(native(request), /唯一/);
  await assert.rejects(native({ ...request, provider: "missing" }), /唯一/);
  await assert.rejects(native({ ...request, provider: "other", account: "acct-" + "0".repeat(24) }), /唯一/);
  assert.deepEqual(calls, discovery(3425));
});

test("Node 转发只消费请求对象自己的账户选择", async t => {
  const { calls } = await gateway(t, [active, { ...active, pin: "route-second" }], success);
  const account = (await accounts({ provider })).accounts[0].account;
  assert.ok(account);
  const inheritedAccount: unknown = Object.assign(Object.create({ account }), request);
  await assert.rejects(native(inheritedAccount), /唯一/);
  assert.deepEqual(calls, discovery(3425));
});

test("JR native 原样透传 $ref 和 $merge，按选定账户发送 JSON，返回原始结果", async t => {
  const { calls, posts } = await gateway(t, [active], success);
  const body = { field: { $ref: "#/definitions/value" }, data: { $merge: [{ a: 1 }, { b: 2 }] } };
  const { registry } = await loadProject(manifest);
  const tasks = expand({ run: { $native: { ...request, body } } }, registry);
  const [row] = await createRuntime(registry).run(tasks, "opaque");
  assert.deepEqual(row.result, response);
  assert.deepEqual(calls, [...discovery(3425), "3425 /api/hello", "3425 POST"]);
  assert.deepEqual(posts, [{
    port: "3425", path: "/v1/magpie/native/custom/v1/infer", account: active.pin, model: "test/item", body,
  }]);
});

test("越权路径、供应商、原始路由标识和非法头在发现前被拒", async t => {
  await offline(t);
  for (const path of ["/abs", "v1/../up", "v1//up", "v1?x", "v1#a", "%2f", "v1\\x", "v1\r\nx"]) {
    await assert.rejects(native({ ...request, path }), /path/);
  }
  for (const invalid of [{ provider: "a/b" }, { provider: ".." }, { account: active.pin }, { account: "" }]) {
    await assert.rejects(native({ ...request, ...invalid }), /provider|account/);
  }
  for (const headers of [
    { Authorization: "x" }, { Host: "x" }, { "X-Magpie-Account": "x" },
    { "ai-model-id": "x\r\na: b" }, { "ai-model-id": 1 },
  ]) {
    await assert.rejects(native({ ...request, headers }), /headers/);
  }
});

test("预先取消和不可编码的正文不联网，诊断不回显取消原因或字段", async t => {
  await offline(t);
  const signal = AbortSignal.abort(new Error("private-reason"));
  await assert.rejects(native(request, { signal }), { name: "AbortError", message: /^(?!.*private).*取消/s });
  const body: Record<string, unknown> = {};
  body["private-field"] = body;
  await assert.rejects(native({ ...request, body }), /^(?!.*private).*JSON/s);
});

test("非本机地址和临时目录根不能用于发现或缓存", async t => {
  const { dir, listen } = await offline(t);
  await listen(3425, { host: "192.0.2.1" });
  await assert.rejects(refresh(), /gateway\.json/);
  await listen(3425);
  // 模拟根也在专属目录内，即使校验回退也不会碰真实缓存。
  override(t, process.platform === "win32" ? "TEMP" : "TMPDIR", dir);
  await assert.rejects(refresh(), /JR_MAGPIE_CACHE_DIR/);
});

test("缓存目标与网关文件重合时停止刷新并保留网关文件", async t => {
  const { dir, calls } = await gateway(t, [active], success);
  const file = join(dir, "magpie.json");
  const original = await readFile(join(dir, "gateway.json"));
  await writeFile(file, original);
  override(t, "JR_MAGPIE_GATEWAY", file);

  await assert.rejects(refresh(), /缓存文件.*网关文件/);
  assert.deepEqual(await readFile(file), original);
  assert.deepEqual(calls, []);
});

test("同端口换实例时合并并发发现；缓存损坏后重新识别，通配监听仍只连回环", async t => {
  const data = [active];
  const { dir, listen, calls, posts } = await gateway(t, data, success);
  await refresh();
  calls.length = 0;
  data[0] = { ...active, pin: "route-after-restart" };
  await listen(3425, { host: "0.0.0.0", started: "restarted" });
  const results = await Promise.allSettled([native(request), native(request)]);
  assert.deepEqual(results, [response, response].map(value => ({ status: "fulfilled", value })));
  assert.deepEqual(calls.splice(0, 2), discovery(3425));
  assert.deepEqual(calls.splice(0).sort(), ["3425 /api/hello", "3425 /api/hello", "3425 POST", "3425 POST"]);
  assert.deepEqual(posts.map(post => post.account), ["route-after-restart", "route-after-restart"]);
  await writeFile(join(dir, "magpie.json"), "{");
  assert.deepEqual(await native(request), response);
  assert.deepEqual(calls, [...discovery(3425), "3425 /api/hello", "3425 POST"]);
});

test("发现期间实例切换则中止，旧路由不落盘也不发送正文", async t => {
  const local = await gateway(t, [active], success, { beforeAccounts: () => local.listen(4000) });
  await assert.rejects(native(request), /实例.*变化/);
  assert.deepEqual(local.calls, discovery(3425));
  await assert.rejects(readFile(join(local.dir, "magpie.json")), { code: "ENOENT" });
});

test("并发发现中取消一个调用，另一请求仍按自己的正文完成", async t => {
  const controller = new AbortController();
  const { calls, posts } = await gateway(t, [active], success, {
    beforeAccounts: () => controller.abort(new Error("private")),
  });
  const cancelled = native({ ...request, body: { input: "cancelled" } }, { signal: controller.signal });
  const [left, right] = await Promise.allSettled([cancelled, native(request)]);
  assert.ok(left.status === "rejected");
  const error: unknown = left.reason;
  assert.ok(error instanceof Error && error.name === "AbortError");
  assert.doesNotMatch(error.message, /private/);
  assert.deepEqual(right, { status: "fulfilled", value: response });
  assert.deepEqual(calls, [...discovery(3425), "3425 /api/hello", "3425 POST"]);
  assert.deepEqual(posts.map(item => item.body), [request.body]);
});

test("最后一个等待者取消会中断发现，等待清理且允许后续重查", { timeout: 3_000 }, async t => {
  const caller = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<void>();
  const local = await gateway(t, [active], success, {
    async beforeAccounts(signal) {
      started.resolve(signal);
      // 请求替身保留完成屏障，检验返回时清理已结束，不只检验错误名。
      await finish.promise;
    },
  });
  const pending = native(request, { signal: caller.signal });
  const rejected = assert.rejects(pending, { name: "AbortError", message: /^(?!.*private).*取消/s });
  try {
    const sharedSignal = await Promise.race([started.promise, rejected.then(() => assert.fail("发现尚未开始"))]);
    caller.abort(new Error("private"));
    assert.equal(sharedSignal.aborted, true);
    assert.equal(await Promise.race([rejected.then(() => "returned"), setImmediate("waiting")]), "waiting");
  } finally {
    finish.resolve();
    await rejected;
  }
  assert.deepEqual(local.calls.splice(0), discovery(3425));
  assert.deepEqual((await readdir(local.dir)).sort(), ["gateway.json", "home"]);
  assert.deepEqual(await native(request), response);
  assert.deepEqual(local.calls, [...discovery(3425), "3425 /api/hello", "3425 POST"]);
});

test("保存失败清除临时文件，保留原目标，下一次可以重新发现", async t => {
  const { dir, calls } = await gateway(t, [active], success);
  const target = join(dir, "magpie.json");
  await mkdir(target);
  await writeFile(join(target, "marker"), "original");
  const before = (await readdir(dir)).sort();
  await assert.rejects(refresh(), /无法保存.*缓存/);
  assert.deepEqual((await readdir(dir)).sort(), before);
  assert.equal(await readFile(join(target, "marker"), "utf8"), "original");
  assert.deepEqual(calls.splice(0), discovery(3425));
  await unlink(join(target, "marker"));
  await rmdir(target);
  assert.deepEqual(await providers(), { port: 3425, providers: [{ id: provider, enabled: 1 }] });
  assert.deepEqual(calls, discovery(3425));
});

test("刷新查询失败保留上一份有效缓存，后续查询仍可使用", async t => {
  let fail = false;
  const { dir, calls } = await gateway(t, [active], success, {
    beforeAccounts() {
      if (fail) throw new Error("synthetic account query failure");
    },
  });
  const summary = await refresh();
  const file = join(dir, "magpie.json");
  const previous = await readFile(file);
  calls.length = 0;
  fail = true;
  await assert.rejects(refresh(), /账户|accounts/);
  assert.deepEqual(await readFile(file), previous);
  assert.deepEqual(await providers(), summary);
  assert.deepEqual(calls, discovery(3425));
});

test("HTTP、读响应断流、无效 JSON 和非建连阶段的拒绝不可重放或泄漏正文", async t => {
  let released = false;
  const httpError = () => new Response(new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode("private")); stream.close(); },
    cancel() { released = true; },
  }), { status: 403 });
  const interrupted = () => new Response(new ReadableStream({
    pull(stream) { stream.error(new Error("private")); },
  }));
  const reset = () => { throw new TypeError("private", { cause: { code: "ECONNRESET" } }); };
  const refused = () => { throw new TypeError("private", { cause: { code: "ECONNREFUSED", syscall: "read" } }); };
  const unknownStage = () => { throw new TypeError("private", { cause: { code: "ECONNREFUSED" } }); };
  const cases = [
    { reply: httpError, reason: /403/ },
    { reply: () => new Response("private"), reason: /JSON/ },
    { reply: interrupted, reason: /响应中断/ },
    { reply: reset, reason: /中断|reset/ },
    { reply: refused, reason: /连接失败/ },
    { reply: unknownStage, reason: /连接失败/ },
  ];
  let reply = success;
  const { calls } = await gateway(t, [active], () => reply());
  await refresh();
  calls.length = 0;
  for (const item of cases) {
    reply = item.reply;
    await assert.rejects(native(request), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, item.reason);
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
    assert.deepEqual(calls.splice(0), ["3425 /api/hello", "3425 POST"]);
  }
  assert.equal(released, true);
});

test("请求正文已发送时取消，不读取响应或再发送", async t => {
  const caller = new AbortController();
  let responseReleased = false;
  const { calls, posts } = await gateway(t, [active], signal => {
    caller.abort(new Error("private"));
    return new Response(new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode("{}")); stream.close(); },
      cancel() { responseReleased = signal.aborted; },
    }));
  });
  await refresh();
  calls.length = 0;
  await assert.rejects(native(request, { signal: caller.signal }), {
    name: "AbortError", message: /^(?!.*private).*取消/s,
  });
  assert.equal(responseReleased, true);
  assert.deepEqual(calls, ["3425 /api/hello", "3425 POST"]);
  assert.deepEqual(posts.map(post => post.body), [request.body]);
});

test("建连被拒也不重新发现或补发", async t => {
  const local = await gateway(t, [active], async () => {
    await local.listen(4352);
    throw new TypeError("refused", { cause: { code: "ECONNREFUSED", syscall: "connect" } });
  });
  await refresh();
  local.calls.length = 0;
  await assert.rejects(native(request), /拒/);
  assert.deepEqual(local.calls, ["3425 /api/hello", "3425 POST"]);
});
test("缓存命中后实例在身份确认期间变化，不发送也不重试", async t => {
  let switchInstance = false;
  const local = await gateway(t, [active], success, {
    async hello() {
      if (switchInstance) await local.listen(4000);
      return { name: "magpie" };
    },
  });
  await refresh();
  local.calls.length = 0;
  switchInstance = true;
  await assert.rejects(native(request), /发送前.*实例.*变化/);
  assert.deepEqual(local.calls, ["3425 /api/hello"]);
  assert.deepEqual(local.posts, []);
});

test("缓存命中后身份确认失败，不发送也不重试", async t => {
  let fail = false;
  const local = await gateway(t, [active], success, {
    hello: () => ({ name: fail ? "other-service" : "magpie" }),
  });
  await refresh();
  local.calls.length = 0;
  fail = true;
  await assert.rejects(native(request), /不是 Magpie/);
  assert.deepEqual(local.calls, ["3425 /api/hello"]);
  assert.deepEqual(local.posts, []);
});
