import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadProject } from "../../../src/project.ts";
import { expand } from "../../../src/request.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { commands } from "./cli.ts";
import { callbackWorkspace, offline, provider, recorded } from "./offline.ts";

const manifest = join(import.meta.dirname, "../jr.yaml");
const answers = { arrived: { type: "boolean", probability: 1 } };
const refreshResult = { routes: [{ id: "fixture", ready: 2 }] };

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
  await writeActions(Object.fromEntries(actions.map(name => [name, { module: `./backend.mjs#${name}` }])));
  await writeProviders({
    a: provider("first", "via"), b: provider("second", "via"),
    bad: provider("bad", "via"), badAnswer: provider("badAnswer", "via"),
    failure: provider("failure", "via"), reload: provider("refresh", "refresh"),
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
  assert.deepEqual(await names(), ["first", "second", "bad", "badAnswer", "failure", "refresh", "refresh"]);
  assert.partialDeepStrictEqual(await query("run", file), { via: "$first", answers });

  // 授权文件不含任何绑定，显式动作仍走请求自己的通道。
  await writeProviders({});
  const { registry } = await loadProject(manifest);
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
