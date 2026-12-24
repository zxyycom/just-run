import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import * as v from "valibot";
import { loadProject } from "../../../src/project.ts";
import { expand } from "../../../src/request.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { providers } from "../src/accounts.ts";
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
  const reported = v.parse(v.array(v.unknown()), summary.providers);
  assert.equal(reported.length, 2);
  assert.deepEqual(new Set(reported), new Set([{ id: provider, enabled: 1 }, { id: "disabled", enabled: 0 }]));
  assert.deepEqual(await query("providers"), summary);
  const list = await query("accounts", provider);
  const rows = v.parse(v.array(v.strictObject({
    provider: v.literal(provider), on: v.boolean(), account: v.nullable(v.string()),
  })), list.accounts);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => !row.on)?.account, null);
  const account = rows.find(row => row.on)?.account;
  assert.ok(account);
  assert.match(account, /^acct-[a-f0-9]{24}$/);
  assert.match(account, new RegExp(accountSchema.pattern));
  assert.doesNotMatch(JSON.stringify([summary, list]), /private|route-|"pin"/);
  assert.deepEqual(calls.splice(0), discovery(3425));

  data.unshift({ ...active, pin: "route-new" });
  const [current, refreshed] = await Promise.allSettled([providers(), refresh()]);
  assert.ok(current.status === "fulfilled");
  assert.ok(refreshed.status === "fulfilled");
  assert.equal(refreshed.value.providers.find(item => item.id === provider)?.enabled, 2);
  await assert.rejects(native(request), /唯一/);
  await assert.rejects(native({ ...request, provider: "disabled", account }), /唯一/);
  assert.deepEqual(calls.splice(0), discovery(3425));
  assert.deepEqual(await native({ ...request, account }), response);
  assert.deepEqual(calls, ["3425 /api/hello", "3425 POST"]);
  assert.equal(posts[0].account, active.pin);
  const cache = await readFile(join(dir, "magpie.json"), "utf8");
  assert.doesNotMatch(cache, /private|route-off|Bearer|sample-input/);
});

test("无路由的启用账户仍导致歧义；找不到供应商或别名时不能回退到唯一账户", async t => {
  const data = [active, { provider, on: true }, { provider: "other", on: true, pin: "other-pin" }];
  const { calls } = await gateway(t, data, success);
  await assert.rejects(native(request), /唯一/);
  await assert.rejects(native({ ...request, provider: "missing" }), /唯一/);
  await assert.rejects(native({ ...request, provider: "other", account: "acct-" + "0".repeat(24) }), /唯一/);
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
  await listen(3425, "192.0.2.1");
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

test("实例变化时合并并发发现；缓存损坏后重新识别，通配监听仍只连回环地址", async t => {
  const { dir, listen, calls } = await gateway(t, [active], success);
  await refresh();
  await listen(4000, "0.0.0.0");
  const results = await Promise.allSettled([native(request), native(request)]);
  assert.deepEqual(results, [response, response].map(value => ({ status: "fulfilled", value })));
  assert.deepEqual(calls.splice(0), [...discovery(3425), ...discovery(4000), "4000 /api/hello", "4000 /api/hello", "4000 POST", "4000 POST"]);
  await writeFile(join(dir, "magpie.json"), "{");
  assert.deepEqual(await native(request), response);
  assert.deepEqual(calls, [...discovery(4000), "4000 /api/hello", "4000 POST"]);
});

test("发现期间实例切换则中止，旧路由不落盘也不发送正文", async t => {
  const local = await gateway(t, [active], success, () => local.listen(4000));
  await assert.rejects(native(request), /实例.*变化/);
  assert.deepEqual(local.calls, discovery(3425));
  await assert.rejects(readFile(join(local.dir, "magpie.json")), { code: "ENOENT" });
});

test("并发发现中取消一个调用，另一请求仍按自己的正文完成", async t => {
  const controller = new AbortController();
  const { posts } = await gateway(t, [active], success, () => controller.abort(new Error("private")));
  const cancelled = native({ ...request, body: { input: "cancelled" } }, { signal: controller.signal });
  const [left, right] = await Promise.allSettled([cancelled, native(request)]);
  assert.ok(left.status === "rejected");
  const error: unknown = left.reason;
  assert.ok(error instanceof Error && error.name === "AbortError");
  assert.doesNotMatch(error.message, /private/);
  assert.deepEqual(right, { status: "fulfilled", value: response });
  assert.deepEqual(posts.map(item => item.body), [request.body]);
});

test("HTTP、断流、无效 JSON 和非建连阶段的拒绝不可重放，不泄漏错误正文", async t => {
  const reset = () => { throw new TypeError("private", { cause: { code: "ECONNRESET" } }); };
  const refused = () => { throw new TypeError("private", { cause: { code: "ECONNREFUSED", syscall: "read" } }); };
  const unknownStage = () => { throw new TypeError("private", { cause: { code: "ECONNREFUSED" } }); };
  const cases = [
    { reply: () => new Response("private", { status: 403 }), reason: /403/ },
    { reply: () => new Response("private"), reason: /JSON/ },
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
  const local = await gateway(t, [active], success, undefined, async () => {
    if (switchInstance) await local.listen(4000);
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
  const local = await gateway(t, [active], success, undefined, () => {
    if (fail) throw new Error("identity unavailable");
  });
  await refresh();
  local.calls.length = 0;
  fail = true;
  await assert.rejects(native(request));
  assert.deepEqual(local.calls, ["3425 /api/hello"]);
  assert.deepEqual(local.posts, []);
});
