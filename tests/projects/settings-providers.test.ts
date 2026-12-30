import assert from "node:assert/strict";
import { test } from "node:test";
import { createProviderReader } from "../../plugins/settings/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const selection = { plugin: "@just-run/object-store", profile: "work", field: "credentials", from: "work-r2" };
const file = "home/.config/jr/settings/.providers.yaml";
const allow = [
  { plugin: selection.plugin, profile: "work", field: "credentials" },
  { plugin: "other", profile: "other", field: "other" },
];
const marker = "PRIVATE_MARKER";
function safe(reason: RegExp) {
  return (error: unknown) => {
    assert(error instanceof Error);
    assert.match(error.message, reason);
    assert(!error.message.includes(marker));
    assert(!error.stack?.includes(marker));
    assert.equal(error.cause, undefined);
    return true;
  };
}

test("按同一条授权逐次取值，允许换绑但工作目录不能接管", async t => {
  const { home, path, put } = await projectWorkspace(t);
  let calls = 0;
  const providers = {
    first: (options: unknown) => ({ options, call: ++calls }),
    second: async () => ++calls,
  };
  const reader = createProviderReader({ home, providers });
  const bind = (use: string) => put(file, { providers: { "work-r2": { use, with: { entry: "demo" }, allow } } });
  await bind("first");
  await put(".providers.yaml", marker);
  assert.equal(calls, 0);
  const cwd = process.cwd();
  process.chdir(path);
  try {
    assert.deepEqual(await reader(selection), { options: { entry: "demo" }, call: 1 });
    assert.deepEqual(await reader(selection), { options: { entry: "demo" }, call: 2 });
    await assert.rejects(async () => createProviderReader({ home: "home", providers })(selection), safe(/绝对路径/));
  } finally {
    process.chdir(cwd);
  }
  await bind("second");
  assert.equal(await reader(selection), 3);
  for (const wrong of [{ plugin: "other" }, { profile: "other" }, { field: "other" }, { profile: undefined }]) {
    await assert.rejects(reader({ ...selection, ...wrong }), safe(/未授权/));
  }
  await put(file, { providers: {
    "work-r2": { use: "first", with: {}, allow: [...allow, { plugin: marker }] },
  } });
  await assert.rejects(reader(selection), safe(/绑定格式/));
  assert.equal(calls, 3);
});

test("内置 env 不被注册同名实现接管，支持字符串和凭据对", async t => {
  const { home, put } = await projectWorkspace(t);
  let calls = 0;
  const reader = createProviderReader({ home, env: { A: "id", B: marker }, providers: { env: () => ++calls } });
  const bind = (options: object) => put(file, { providers: { "work-r2": { use: "env", with: options, allow } } });
  await bind({ name: "A" });
  assert.equal(await reader(selection), "id");
  await bind({ accessKeyId: "A", secretAccessKey: "B" });
  assert.deepEqual(await reader(selection), { accessKeyId: "id", secretAccessKey: marker });
  await bind({ name: "MISSING" });
  await assert.rejects(reader(selection), safe(/取值失败/));
  assert.equal(calls, 0);
});

test("错误、缺失与取消安全失败，取消后不交付迟到结果", { timeout: 5_000 }, async t => {
  const { home, put } = await projectWorkspace(t);
  let calls = 0;
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const pending = Promise.withResolvers<string>();
  const reader = createProviderReader({ home, providers: {
    fail: () => { calls++; throw Error(marker); },
    pending: (_, signal) => { calls++; started.resolve(signal); return pending.promise; },
  } });
  const bind = (use: string) => put(file, { providers: { "work-r2": { use, with: {}, allow } } });
  await assert.rejects(reader(selection), safe(/缺少/));
  await put(file, marker + ": [");
  await assert.rejects(reader(selection), safe(/语法/));
  await bind("missing");
  await assert.rejects(reader(selection), safe(/未启用/));
  await bind("fail");
  await assert.rejects(reader(selection), safe(/取值失败/));
  await assert.rejects(reader(selection, AbortSignal.abort(marker)), safe(/取消/));
  assert.equal(calls, 1);
  await bind("pending");
  const controller = new AbortController();
  controller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
  const result = reader(selection, controller.signal);
  try {
    const signal = await Promise.race([started.promise, result.then(() => assert.fail("提供方未进入便返回"))]);
    assert.equal(signal, controller.signal);
    controller.abort(marker);
    await assert.rejects(result, safe(/取消/));
  } finally {
    pending.resolve(marker);
  }
  assert.equal(calls, 2);
});
