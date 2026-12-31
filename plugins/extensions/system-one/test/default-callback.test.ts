import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadActions } from "../../../local/requests.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { commands } from "./cli.ts";
import { listModels, runFile } from "../commands.ts";
import { callbackWorkspace, offline, provider, recorded } from "./offline.ts";

const manifest = join(import.meta.dirname, "../jr.yaml");
const answers = { arrived: { type: "boolean", probability: 1 } };
const refreshResult = { routes: [{ id: "fixture", ready: 2 }] };

test("型号查询预取消不取值；查询与刷新分步时 first 只在本次命令复用，each 重新选绑定", async t => {
  const { root, systemOne, writeProviders, writeActions } = await callbackWorkspace(t);
  delete process.env.SYSTEM_ONE_MODELS_SNAPSHOT;
  const requests = join(systemOne, "settings.jr");
  await mkdir(requests);
  const configure = (load: string) => writeFile(join(requests, "catalog.yaml"), JSON.stringify({
    load, provides: ["modelsSnapshot", "refresh"], run: { $select: {} },
  }));
  const file = join(root, "backend.mjs");
  await writeFile(file, `
    export let calls = 0;
    export function select() {
      return {
        modelsSnapshot: ${JSON.stringify(join(import.meta.dirname, "../examples/model-snapshot.json"))},
        refresh: ++calls % 2 ? "a" : "b",
      };
    }
    export function first() { return "first"; }
    export function second() { return "second"; }
  `);
  await writeActions({ select: "./backend.mjs#select", first: "./backend.mjs#first", second: "./backend.mjs#second" });
  await writeProviders({ a: provider("first", "refresh"), b: provider("second", "refresh") });
  const backend = await import(pathToFileURL(file).href);
  const { query } = await commands(manifest, "system-one");
  const detail = () => query("models", "baseten/bison-1", "--refresh");
  await configure("first");
  // 只在刷新前才检查取消也会报 AbortError，但已经执行了快照取值动作。
  const cancelled = listModels({ model: "baseten/bison-1", refresh: true }, { signal: AbortSignal.abort() });
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(backend.calls, 0);
  assert.partialDeepStrictEqual(await detail(), { gateways: { vercel: { contextTokens: 37 } }, refresh: "first" });
  assert.equal(backend.calls, 1);
  const list = await query("models", "--context", "38", "--refresh");
  assert.partialDeepStrictEqual(list, { models: [{ model: "baseten/bison-1", formats: ["openrouter"] }], refresh: "second" });
  assert.equal(backend.calls, 2);
  await configure("each");
  assert.equal((await detail()).refresh, "second");
  assert.equal(backend.calls, 4);
});

test("内联取值只选择绑定名：校验通过后才选通道，刷新不借用发送授权", async t => {
  const { dir, root, writeValues, writeProviders, writeActions } = await callbackWorkspace(t);
  const log = join(root, "calls.jsonl");
  await writeFile(join(root, "backend.mjs"), `
    import { appendFile } from "node:fs/promises";
    const record = name => appendFile(new URL("./calls.jsonl", import.meta.url), JSON.stringify(name) + "\\n");
    export async function choose({field}) { await record(field); return "transport"; }
    export async function send() { await record("send"); return { answers: ${JSON.stringify(answers)} }; }
  `);
  await writeActions({ choose: "./backend.mjs#choose", send: "./backend.mjs#send" });
  await writeValues({ via: { $choose: { field: "via" } }, refresh: { $choose: { field: "refresh" } } });
  await writeProviders({ transport: provider("send", "via") });
  const { query, invoke } = await commands(manifest, "system-one");
  const file = join(dir, "input.json");
  const sample = await query("examples", "boolean");
  await writeFile(file, JSON.stringify({ ...sample, input: [{ file: "missing.png" }] }));
  await query(file);
  await query("models");
  assert.match((await invoke("run", file)).stderr, /附件/);
  assert.deepEqual(await recorded(log), []);
  assert.match((await invoke("models", "--refresh")).stderr, /未授权/);
  assert.deepEqual(await recorded(log), ["refresh"]);
  await writeFile(file, JSON.stringify(sample));
  assert.partialDeepStrictEqual(await query("run", file), { via: "$send", answers });
  assert.deepEqual(await recorded(log), ["refresh", "via", "send"]);
});

test("取值动作失败时指出所选字段，不回显动作异常，不回退到低层发送绑定", async t => {
  const { root, writeValues, writeProviders, writeActions } = await callbackWorkspace(t);
  const global = join(root, "settings/@just-run/system-one");
  await mkdir(global, { recursive: true });
  await writeFile(join(global, "settings.yaml"), "via: fallback\n");
  await writeValues({ via: { $choose: {} } });
  await writeProviders({ fallback: provider("send", "via") });
  await writeActions({ choose: "./backend.mjs#choose", send: "./backend.mjs#send" });
  await writeFile(join(root, "backend.mjs"), `
    import { appendFile } from "node:fs/promises";
    const record = name => appendFile(new URL("./calls.jsonl", import.meta.url), JSON.stringify(name) + "\\n");
    export async function choose() { await record("choose"); throw Error("private-selector-error"); }
    export async function send() { await record("send"); return { answers: ${JSON.stringify(answers)} }; }
  `);
  const { invoke } = await commands(manifest, "system-one");
  const result = await invoke("run", join(import.meta.dirname, "../examples/single.yaml"));
  assert.equal(result.exitCode, 1);
  assert.doesNotMatch(result.stderr, /private-selector-error/);
  assert.match(result.stderr, /via/);
  assert.deepEqual(await recorded(join(root, "calls.jsonl")), ["choose"]);
});

test("受信默认通道可替换，刷新独立，查询和显式 JR 通道不执行默认动作", async t => {
  const { dir, root, systemOne, writeValues, writeProviders, writeActions } = await callbackWorkspace(t);
  const log = join(dir, "calls.jsonl");
  await writeFile(join(root, "backend.mjs"), `
    import { appendFile } from "node:fs/promises";
    const log = ${JSON.stringify(log)};
    async function record(name, input) { await appendFile(log, JSON.stringify({name, input}) + "\\n"); }
    export async function first(input) { await record("first", input); return {answers: ${JSON.stringify(answers)}}; }
    export async function second(input) { await record("second", input); return {answers: ${JSON.stringify(answers)}}; }
    export async function refresh(input) { await record("refresh", input); return ${JSON.stringify(refreshResult)}; }
    export async function select(input) { await record("select", input); return {via: "a"}; }
    export async function bad(input) { await record("bad", input); return {answers: []}; }
    export async function badAnswer(input) { await record("badAnswer", input); return {answers: {arrived: {type: "boolean", probability: 2}}}; }
    export async function failure(input) { await record("failure", input); throw new Error("synthetic-failure"); }
  `);
  const actions = ["first", "second", "refresh", "bad", "badAnswer", "failure", "select"];
  await writeActions({
    ...Object.fromEntries(actions.map(name => [name, { module: `./backend.mjs#${name}` }])),
    "bad$name": "./backend.mjs#first",
  });
  await writeProviders({
    a: provider("first", "via"), b: provider("second", "via"),
    bad: provider("bad", "via"), badAnswer: provider("badAnswer", "via"),
    failure: provider("failure", "via"), reload: provider("refresh", "refresh"),
    invalidName: provider("bad$name", "via"),
  });
  const select = (via: string) => writeValues({ via, refresh: "reload" });
  const calls = () => recorded<{ name: string; input: unknown }>(log);
  const names = async () => (await calls()).map(row => row.name);
  await writeValues({ via: "a", refresh: "a" }); // a 没有 refresh 授权。
  const { query, invoke } = await commands(manifest, "system-one");
  const sample = await query("examples", "boolean");
  const file = join(dir, "input.json");
  await writeFile(file, JSON.stringify(sample));
  await query("schema");
  const catalog = await query("models", "--input", "video");
  const checked = await query(file);
  assert.ok(!Object.hasOwn(checked, "via"));
  assert.deepEqual(await calls(), []);
  assert.partialDeepStrictEqual(await query("run", file), { via: "$first", answers });
  await select("b");
  assert.partialDeepStrictEqual(await query("run", file), { via: "$second", answers });
  await select("invalidName");
  const invalidName = await invoke("run", file);
  assert.equal(invalidName.exitCode, 1);
  assert.match(invalidName.stderr, /via.*动作名/);
  // 结构契约失败先于题目解码；两类失败和动作异常都不重试。
  for (const [name, diagnostic] of [
    ["bad", /不符合调用方返回契约/], ["badAnswer", /答案/], ["failure", /回调目标执行失败/],
  ] as const) {
    await select(name);
    const failed = await invoke("run", file);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, diagnostic);
    assert.doesNotMatch(failed.stderr, /synthetic-failure/);
  }
  assert.deepEqual(await names(), ["first", "second", "bad", "badAnswer", "failure"]);
  await select("reload"); // reload 没有 via 授权，不妨碍 refresh。
  assert.deepEqual(await query("models", "--input", "video", "--refresh"), { ...catalog, refresh: refreshResult });
  assert.deepEqual((await calls()).at(-1), { name: "refresh", input: {} });
  const unauthorized = await invoke("run", file);
  assert.equal(unauthorized.exitCode, 1);
  assert.match(unauthorized.stderr, /未授权/);

  // 动态来源只在需要 via 时取得绑定名。
  const requests = join(systemOne, "settings.jr");
  await mkdir(requests, { recursive: true });
  await writeFile(join(requests, "via.yaml"), JSON.stringify({ provides: ["via"], run: { "$select": {} } }));
  await writeValues({ refresh: "reload" });
  await query("check-media", file);
  await query("models", "--refresh");
  const missing = join(dir, "missing-media.json");
  await writeFile(missing, JSON.stringify({ ...sample, input: [{ file: "missing.png" }] }));
  const preflight = await invoke("run", missing);
  assert.equal(preflight.exitCode, 1);
  assert.match(preflight.stderr, /附件|素材/);
  assert.deepEqual(await names(), ["first", "second", "bad", "badAnswer", "failure", "refresh", "refresh"]);
  assert.partialDeepStrictEqual(await query("run", file), { via: "$first", answers });

  // 授权文件不含任何绑定，显式动作仍走请求自己的通道。
  await writeProviders({});
  const { registry } = await loadActions(manifest);
  const send = t.mock.fn(() => ({ answers }));
  registry.set("send", { version: "local", plugin: { default: send } });
  const [row] = await createRuntime(registry).run(expand({ run: { "$system-one": { ...sample, via: { $send: {} } } } }, registry), "explicit");
  assert.partialDeepStrictEqual(row.result, { via: "$send", answers });
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(await names(), ["first", "second", "bad", "badAnswer", "failure", "refresh", "refresh", "select", "first"]);
  const denied = await invoke("run", file);
  assert.equal(denied.exitCode, 1);
  assert.match(denied.stderr, /绑定|授权/);
});

test("取消已进入发送的单次 run：目标收到信号，取消不重发", { timeout: 5_000 }, async t => {
  const { dir, root, writeActions, writeProviders, writeValues } = await callbackWorkspace(t);
  const latch = join(root, "latch.mjs");
  await writeFile(latch, `
    export const started = Promise.withResolvers();
    export const stopped = Promise.withResolvers();
    export let calls = 0;
    export default async function send(_, { signal }) {
      calls++;
      started.resolve();
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      stopped.resolve(signal.aborted);
      return { answers: ${JSON.stringify(answers)} };
    }
  `);
  await writeActions({ send: "./latch.mjs" });
  await writeProviders({ local: provider("send", "via") });
  await writeValues({ via: "local" });
  const file = join(dir, "cancel.json");
  const attemptId = randomUUID();
  await writeFile(file, JSON.stringify({
    format: "vercel", model: "google/gemini-decision-2", attemptId, details: true,
    input: "test", questions: { arrived: { boolean: "arrived?" } },
  }));
  const target = await import(pathToFileURL(latch).href);
  const controller = new AbortController();
  const result = runFile({ file }, { cli: { cwd: dir, async *stdin() {} }, signal: controller.signal });
  await Promise.race([target.started.promise, result.then(() => assert.fail("发送目标没有等待取消"))]);
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(await target.stopped.promise, true);
  assert.equal(target.calls, 1);
  using db = new DatabaseSync(join(dir, "metrics.sqlite"), { readOnly: true });
  const rows = db.prepare("SELECT attempt_id, stage, outcome, text_bytes, attachment_bytes FROM system_one_requests").all();
  assert.deepEqual(rows.map(row => [row.attempt_id, row.stage, row.outcome]), [[attemptId, "transport", "cancelled"]]);
  assert.partialDeepStrictEqual({ ...rows[0] }, { text_bytes: 12, attachment_bytes: 0 });
});

test("未设置默认动作时离线入口可用；发送与刷新各自指出缺少的设置", async t => {
  const { dir } = await offline(t);
  const { query, invoke } = await commands(manifest, "system-one");
  const sample = { ...await query("examples", "boolean"), account: "demo" };
  const file = join(dir, "input.json");
  await writeFile(file, JSON.stringify(sample));
  assert.equal((await query(file)).mode, "check");
  assert.equal((await query("check-media", file)).mode, "check");
  for (const [args, field] of [[["run", file], "via"], [["models", "--refresh"], "refresh"]] as const) {
    const failed = await invoke(...args);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, new RegExp("配置 " + field));
  }
});
