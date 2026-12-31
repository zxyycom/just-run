import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { expand } from "../../../dsl/request.ts";
import { object, type Json } from "../../../contracts/model.ts";
import { loadActions } from "../../../local/requests.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import decide, { type Attempt } from "../src/action.ts";
import { examples, singleExample } from "../src/discovery.ts";
import { commands } from "./cli.ts";
import { callbackWorkspace, defaultChannel, offline, provider } from "./offline.ts";

const root = join(import.meta.dirname, "..");
const manifest = join(root, "jr.yaml");
const consumer = join(root, "examples/offline/jr.yaml");
const otherTable = readFileSync(new URL("./sql/other-owner.sql", import.meta.url), "utf8");
const readAttempts = readFileSync(new URL("./sql/read-attempts.sql", import.meta.url), "utf8");

function createSharedDatabase(file: string) {
  using db = new DatabaseSync(file);
  db.exec(otherTable);
}

function rows(file: string) {
  using db = new DatabaseSync(file, { readOnly: true });
  return db.prepare(readAttempts).all();
}

test("每次发送的附件、默认通道和统计共用 first 结果，显式 JR 通道也复用附件阶段的设置", async t => {
  const { dir, root, systemOne, writeProviders, writeActions } = await callbackWorkspace(t);
  delete process.env.SYSTEM_ONE_MEDIA_ROOT;
  delete process.env.SYSTEM_ONE_METRICS_DISABLED;
  delete process.env.SYSTEM_ONE_METRICS_DB;
  const requests = join(systemOne, "settings.jr");
  await mkdir(requests);
  await writeFile(join(requests, "local.yaml"), JSON.stringify({
    provides: ["mediaRoot", "via", "metricsDisabled", "metricsDb"], run: { $local: {} },
  }));
  const file = join(root, "backend.mjs");
  await writeFile(file, `
    import { join } from "node:path";
    export let calls = 0;
    export function local() {
      const mediaRoot = ${JSON.stringify(dir)};
      return { mediaRoot, via: "transport", metricsDisabled: "0", metricsDb: join(mediaRoot, ++calls + ".sqlite") };
    }
    export function send() { return { answers: { arrived: { type: "boolean", probability: 1 } } }; }
  `);
  await writeActions({ local: "./backend.mjs#local", send: "./backend.mjs#send" });
  await writeProviders({ transport: provider("send", "via") });
  const backend = await import(pathToFileURL(file).href);
  const input = { ...singleExample({ kind: "boolean" }), input: [{ file: "item.png" }] };
  await writeFile(join(dir, "item.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  const request = join(dir, "input.json");
  await writeFile(request, JSON.stringify(input));
  const { query } = await commands(manifest, "system-one");
  const first = join(dir, "1.sqlite");
  createSharedDatabase(first);
  assert.equal((await query("run", request)).via, "$send");
  assert.equal(backend.calls, 1);
  assert.deepEqual(rows(first).map(row => row.via), ["$send"]);

  const second = join(dir, "2.sqlite");
  createSharedDatabase(second);
  const { registry } = await loadActions(consumer);
  const task = expand({ run: { "$system-one": { ...input, via: { $offline: {} } } } }, registry);
  await createRuntime(registry).run(task, "explicit");
  assert.equal(backend.calls, 2);
  assert.deepEqual(rows(second).map(row => row.via), ["$offline"]);
});

test("查询、预检和显式停记都不创建数据库", async t => {
  const { dir } = await offline(t);
  const database = join(dir, "metrics.sqlite");
  const { query } = await commands(manifest, "system-one");
  assert.deepEqual(await query("metrics"), { database, table: "system_one_requests", enabled: true });
  await query("check-media", join(root, "examples/single.yaml"));
  assert.equal(existsSync(database), false);
  process.env.SYSTEM_ONE_METRICS_DISABLED = "1";
  assert.equal((await query("metrics")).enabled, false);
  const { registry } = await loadActions(consumer);
  const attemptId = randomUUID();
  const task = expand({ run: { "$system-one": { ...examples.boolean, via: { $offline: {} }, details: true, attemptId } } }, registry);
  const [row] = await createRuntime(registry).run(task, "disabled");
  assert.partialDeepStrictEqual(row.result, { attemptId, answers: { arrived: { probability: 1 } } });
  assert.equal(existsSync(database), false);
});

test("相对统计路径不启用本机写库，不阻断发送或显式观察", async t => {
  await offline(t);
  const database = "relative-metrics.sqlite";
  process.env.SYSTEM_ONE_METRICS_DB = database;
  const { query } = await commands(manifest, "system-one");
  assert.deepEqual(await query("metrics"), { database, table: "system_one_requests", enabled: false });

  const { registry } = await loadActions(manifest);
  const answers = { arrived: { type: "boolean", probability: 1 } };
  const send = t.mock.fn(() => ({ answers }));
  const observe = t.mock.fn(() => null);
  registry.set("send", { version: "local", plugin: { default: send } });
  registry.set("observe", { version: "local", plugin: { default: observe } });
  const runtime = createRuntime(registry);
  const run = (id: string, onAttempt?: Json) => runtime.run(expand({
    run: { "$system-one": { ...examples.boolean, via: { $send: {} }, ...(onAttempt && { onAttempt }) } },
  }, registry), id);
  const warn = t.mock.method(console, "error", () => {});
  assert.partialDeepStrictEqual((await run("local"))[0].result, { answers });
  assert.partialDeepStrictEqual((await run("explicit", { $observe: {} }))[0].result, { answers });
  assert.equal(send.mock.callCount(), 2);
  assert.equal(observe.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 0);
});

test("CLI 与 JR 动作共用一张统计表，不覆盖其他表；零费用区别于缺失且不保存业务原文", async t => {
  const { dir, requests } = await defaultChannel(t, {
    answers: { "sensitive-id": { type: "boolean", probability: 1 } },
    usage: { inputTokens: 13, outputTokens: 0 }, providerMetadata: { gateway: { cost: "0" } },
    model: "sensitive-response",
  });
  const database = join(dir, "metrics.sqlite");
  createSharedDatabase(database);
  const { query } = await commands(manifest, "system-one");
  const file = join(dir, "sensitive-file.json");
  const attemptId = randomUUID();
  await writeFile(file, JSON.stringify({
    ...singleExample({ kind: "boolean" }), input: "sensitive-input", account: "sensitive-account", details: true, attemptId,
    questions: { "sensitive-id": { boolean: "sensitive-question" } },
  }));
  const result = await query("run", file);
  assert.equal(result.attemptId, attemptId);
  const { registry } = await loadActions(consumer);
  registry.set("deny", { version: "local", plugin: { default: () => ({ answers: { arrived: { type: "refusal" } } }) } });
  const task = expand({ run: { "$system-one": { ...examples.boolean, via: { $deny: {} } } } }, registry);
  await createRuntime(registry).run(task, "refusal");
  const attempts = rows(database);
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0].request_id, attempts[1].request_id);
  assert.notEqual(attempts[0].request_id, attemptId);
  assert.partialDeepStrictEqual({ ...attempts[0] }, {
    attempt_id: attemptId, outcome: "ok", stage: "done", provider: "vercel", via: "$send", question_types: '["boolean"]',
    question_count: 1, upstream_questions: 1, text_bytes: 33, attachment_bytes: 0,
    input_tokens: 13, output_tokens: 0, cost_usd: 0, request_bytes: result.requestBytes,
    response_bytes: result.responseBytes, other_value: "unchanged",
  });
  assert.partialDeepStrictEqual({ ...attempts[1] }, {
    attempt_id: null, outcome: "refusal", cost_usd: null, request_bytes: null, text_bytes: null, attachment_bytes: null,
  });
  assert.equal((await requests()).length, 1);
  assert.equal(readFileSync(database).includes("sensitive-"), false);
});

test("JR 显式观察替代本机写库；预检和停记均不触发，统计故障不改成功或失败", async t => {
  const { dir } = await offline(t);
  const { registry } = await loadActions(consumer);
  const attempts: Json[] = [];
  const warn = t.mock.method(console, "error", () => {});
  const send = t.mock.fn((): object => { throw new Error("channel-failed"); });
  send.mock.mockImplementationOnce(() => ({
    answers: { arrived: { type: "boolean", probability: 1 } }, usage: { inputTokens: 7 },
  }));
  registry.set("send", { version: "local", plugin: { default: send } });
  registry.set("observe", { version: "local", plugin: { default: async value => {
    attempts.push(value);
    throw new Error("private-observer-error");
  } } });
  const input = {
    ...examples.boolean, account: "private-user", input: "private-input",
    questions: { arrived: { boolean: "private-question" } },
    via: { $send: {} }, onAttempt: { $observe: {} },
  };
  const runtime = createRuntime(registry);
  const call = (id: string, attemptId: string, action = "$system-one") =>
    runtime.run(expand({ run: { [action]: { ...input, attemptId } } }, registry), id);
  const ok = randomUUID(), failed = randomUUID();
  await call("check", ok, "$system-one.check");
  assert.equal(attempts.length, 0);
  assert.equal(send.mock.callCount(), 0);
  const [row] = await call("ok", ok);
  assert.ok(object(row.result) && !Object.hasOwn(row.result, "attemptId"));
  assert.partialDeepStrictEqual(row.result, { usage: { inputTokens: 7 } });
  await assert.rejects(call("fail", failed), /channel-failed/);
  assert.equal(attempts.length, 2);
  for (const event of attempts) {
    assert.ok(object(event) && !Object.hasOwn(event, "textBytes") && !Object.hasOwn(event, "attachmentBytes"));
  }
  assert.partialDeepStrictEqual(attempts[0], {
    attemptId: ok, via: "$send", stage: "done", outcome: "ok", usage: { inputTokens: 7 },
  });
  assert.partialDeepStrictEqual(attempts[1], { attemptId: failed, stage: "transport", outcome: "failed" });
  assert.doesNotMatch(JSON.stringify(attempts), /private-|arrived|answers|channel-failed/);
  assert.equal(warn.mock.callCount(), 2);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /private-/);
  process.env.SYSTEM_ONE_METRICS_DISABLED = "1";
  await assert.rejects(call("disabled", randomUUID()), /channel-failed/);
  assert.equal(attempts.length, 2);
  assert.equal(send.mock.callCount(), 3);
  assert.equal(existsSync(join(dir, "metrics.sqlite")), false);
});

test("区分通道与解码失败；统计库不能写时不改变模型结果或重放发送", async t => {
  const { dir } = await offline(t);
  const database = join(dir, "metrics.sqlite");
  createSharedDatabase(database);
  const { registry } = await loadActions(consumer);
  const answers = { arrived: { type: "boolean", probability: 1 } };
  const send = t.mock.fn((): object => ({ answers }));
  send.mock.mockImplementationOnce(() => { throw new Error("sensitive-error"); });
  send.mock.mockImplementationOnce(() => ({ answers: {}, usage: { inputTokens: 8 } }), 1);
  registry.set("send", { version: "local", plugin: { default: send } });
  const runtime = createRuntime(registry);
  const input = ["件", { file: "sensitive-paper.pdf" }];
  await writeFile(join(dir, "sensitive-paper.pdf"), "%PDF-1.7");
  const run = (id: string, attemptId: string) => runtime.run(expand({
    run: { "$system-one": { ...examples.boolean, input, details: true, attemptId, via: { $send: {} } } },
  }, registry), id);
  const transport = randomUUID(), decode = randomUUID(), success = randomUUID();
  await assert.rejects(run("failed", transport), /sensitive-error/);
  await assert.rejects(run("invalid", decode), /答案/);
  const attempts = rows(database);
  assert.deepEqual(attempts.map(row => [row.attempt_id, row.stage, row.outcome, row.input_tokens]), [
    [transport, "transport", "failed", null], [decode, "decode", "failed", 8],
  ]);
  for (const row of attempts) assert.partialDeepStrictEqual({ ...row }, { text_bytes: 24, attachment_bytes: 8 });
  assert.equal(attempts[0].response_bytes, null);
  assert.equal(typeof attempts[1].response_bytes, "number");
  assert.equal(readFileSync(database).includes("sensitive-"), false);
  process.env.SYSTEM_ONE_METRICS_DB = dir;
  const warn = t.mock.method(console, "error", () => {});
  assert.partialDeepStrictEqual((await run("success", success))[0].result, { attemptId: success, answers });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 3);
});

test("等待统计回调完成，但不让回调改写调用结果", async t => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const answers = { arrived: { type: "boolean", probability: 1 } };
  const send = t.mock.fn(async () => ({ answers, usage: { inputTokens: 7 } }));
  let returned = false;
  const result = decide({ ...examples.boolean, details: true }, send, undefined, async attempt => {
    if (attempt.usage) attempt.usage.inputTokens = 99;
    attempt.timing.transportMs = -1;
    entered.resolve();
    await release.promise;
  }).finally(() => { returned = true; });
  try {
    // 若实现跳过回调，直接等待 entered 会挂住；先完成的动作则明确失败。
    await Promise.race([entered.promise, result]);
    await setImmediate();
    assert.equal(returned, false);
  } finally {
    release.resolve();
    await result;
  }
  const row = await result;
  assert.equal(row.usage.inputTokens, 7);
  assert.ok(row.timing && row.timing.transportMs >= 0);
  assert.equal(send.mock.callCount(), 1);
});

test("发送前取消不记录；发送失败时保留通道错误并记录取消", async t => {
  const attemptId = randomUUID();
  const request = { ...examples.boolean, attemptId, details: true, input: "件" };
  const sendError = new Error("synthetic-send-cancel");
  const controller = new AbortController();
  const send = t.mock.fn(async () => {
    controller.abort();
    throw sendError;
  });
  const observe = t.mock.fn(async (_attempt: Attempt) => {});
  await assert.rejects(decide(request, send, AbortSignal.abort(), observe), { name: "AbortError" });
  assert.equal(send.mock.callCount(), 0);
  assert.equal(observe.mock.callCount(), 0);
  await assert.rejects(decide(request, send, controller.signal, observe), error => error === sendError);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(observe.mock.callCount(), 1);
  assert.partialDeepStrictEqual(observe.mock.calls[0].arguments[0], {
    attemptId, stage: "transport", outcome: "cancelled", timing: { decodeMs: null }, textBytes: 24, attachmentBytes: 0,
  });
});

test("通道在取消后返回答案，不报告成功或重复发送", async t => {
  const controller = new AbortController();
  const send = t.mock.fn(async () => {
    controller.abort();
    return { answers: { arrived: { type: "boolean", probability: 1 } } };
  });
  const observe = t.mock.fn(async (_attempt: Attempt) => {});
  await assert.rejects(decide(examples.boolean, send, controller.signal, observe), { name: "AbortError" });
  assert.equal(send.mock.callCount(), 1);
  assert.equal(observe.mock.callCount(), 1);
  assert.partialDeepStrictEqual(observe.mock.calls[0].arguments[0], { stage: "transport", outcome: "cancelled" });
});
