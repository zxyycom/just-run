import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createSettings } from "../../plugins/settings/index.ts";
import { createProviderReader } from "../../plugins/settings/providers.ts";

const selection = { plugin: "@just-run/object-store", profile: "work", field: "credentials", from: "work-r2" };
const allow = [{ plugin: selection.plugin, profile: "work", field: "credentials" }];
const marker = "PRIVATE_MARKER";
const safe = (error: unknown) => {
  assert(error instanceof Error);
  assert(!error.message.includes(marker));
  assert.equal(error.cause, undefined);
  return true;
};

test("受信绑定惰性选择注册实现，切换不改变消费方；工作目录不能接管", async t => {
  const root = await mkdtemp(join(tmpdir(), "jr-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const path = join(home, ".config/jr/settings/.providers.yaml");
  await mkdir(dirname(path), { recursive: true });
  let calls = 0;
  const reader = createProviderReader({ home, providers: {
    first: options => { calls++; return options; },
    second: async options => { calls++; return { selected: options }; },
  } });
  const bind = (use: string) => writeFile(path, JSON.stringify({ providers: { "work-r2": { use, with: { entry: "demo" }, allow } } }));
  await bind("first");
  await writeFile(join(root, ".providers.yaml"), marker);
  assert.equal(calls, 0);
  const cwd = process.cwd();
  process.chdir(root);
  try {
    assert.deepEqual(await reader(selection), { entry: "demo" });
    await assert.rejects(async () => createProviderReader({ home: "home", providers: {
      first: () => { calls++; return marker; },
    } })(selection), safe);
  } finally {
    process.chdir(cwd);
  }
  await bind("second");
  assert.deepEqual(await reader(selection), { selected: { entry: "demo" } });
  assert.equal(calls, 2);
  for (const wrong of [{ plugin: "other" }, { profile: "other" }, { field: "other" }, { profile: undefined }]) {
    await assert.rejects(reader({ ...selection, ...wrong }), safe);
  }
  assert.equal(calls, 2);
  await writeFile(path, JSON.stringify({ providers: {
    "work-r2": { use: "first", with: {}, allow: [...allow, { plugin: "*" }] },
  } }));
  await assert.rejects(reader(selection), safe);
  assert.equal(calls, 2);
});

test("内置 env 不被注册同名实现接管，支持字符串和凭据对", async t => {
  const root = await mkdtemp(join(tmpdir(), "jr-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, ".config/jr/settings/.providers.yaml");
  await mkdir(dirname(path), { recursive: true });
  let calls = 0;
  const reader = createProviderReader({ home: root, env: { A: "id", B: marker }, providers: { env: () => { calls++; return "hijacked"; } } });
  const bind = (options: object) => writeFile(path, JSON.stringify({ providers: { "work-r2": { use: "env", with: options, allow } } }));
  await bind({ name: "A" });
  assert.equal(await reader(selection), "id");
  await bind({ accessKeyId: "A", secretAccessKey: "B" });
  assert.deepEqual(await reader(selection), { accessKeyId: "id", secretAccessKey: marker });
  await bind({ name: "MISSING" });
  await assert.rejects(reader(selection), safe);
  assert.equal(calls, 0);
});

test("错误、缺失与取消安全失败，取消后不交付迟到结果", { timeout: 5_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "jr-providers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, ".config/jr/settings/.providers.yaml");
  await mkdir(dirname(path), { recursive: true });
  let calls = 0;
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const pending = Promise.withResolvers<string>();
  const reader = createProviderReader({ home: root, providers: {
    fail: () => { calls++; throw Error(marker); },
    pending: (_, signal) => { calls++; started.resolve(signal); return pending.promise; },
  } });
  const bind = (use: string) => writeFile(path, JSON.stringify({ providers: { "work-r2": { use, with: {}, allow } } }));
  await assert.rejects(reader(selection), safe);
  await writeFile(path, marker + ": [");
  await assert.rejects(reader(selection), safe);
  await bind("missing");
  await assert.rejects(reader(selection), safe);
  await bind("fail");
  await assert.rejects(reader(selection), safe);
  const aborted = new AbortController();
  aborted.abort(marker);
  await assert.rejects(reader(selection, aborted.signal), safe);
  assert.equal(calls, 1);
  await bind("pending");
  const controller = new AbortController();
  controller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
  const result = reader(selection, controller.signal);
  try {
    assert.equal(await started.promise, controller.signal);
    controller.abort(marker);
    await assert.rejects(result, error => {
      assert(error instanceof Error);
      assert.match(error.message, /取消/);
      return safe(error);
    });
  } finally {
    pending.resolve(marker);
  }
  assert.equal(calls, 2);
});

test("受信普通值入口：显式值优先，同批仅取一次，结果校验失败不回退", async t => {
  const home = await mkdtemp(join(tmpdir(), "jr-option-provider-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, ".config/jr/settings/.providers.yaml");
  await mkdir(dirname(path), { recursive: true });
  const plugin = "@demo/worker";
  const field = "retries";
  const declaration = { id: plugin, fields: { retries: { type: "integer", minimum: 0, maximum: 3 } } };
  await writeFile(path, JSON.stringify({ providers: { retryPolicy: {
    use: "policy", with: { retries: 2 }, allow: [{ plugin, profile: "default", field }],
  } } }));
  let calls = 0;
  let invalid: unknown;
  const read = createProviderReader({ home, providers: { policy: options => {
    calls++;
    assert.deepEqual(options, { retries: 2 });
    return invalid ?? 2;
  } } });
  const settings = createSettings(declaration, { home, cwd: home, jrHome: join(home, "jr"), env: {} });
  function batch(explicit: { retries?: number }) {
    let value: Promise<unknown> | undefined;
    return () => value ??= (async () => {
      const { values } = await settings.resolve(explicit);
      if (values.retries !== undefined) return values.retries;
      const retries = await read({ plugin, field, from: "retryPolicy" });
      if (typeof retries !== "number" || !Number.isInteger(retries) || retries < 0 || retries > 3) {
        throw Error("取值策略须返回 0–3 的整数");
      }
      return retries;
    })();
  }
  assert.equal(await batch({ retries: 0 })(), 0);
  await assert.rejects(batch({ retries: 4 })());
  assert.equal(calls, 0);
  const retry = batch({});
  assert.deepEqual(await Promise.all([retry(), retry()]), [2, 2]);
  assert.equal(calls, 1);
  for (const result of [marker, 4]) {
    invalid = result;
    const failed = batch({});
    await assert.rejects(failed(), safe);
    await assert.rejects(failed(), safe);
  }
  assert.equal(calls, 3);
});
