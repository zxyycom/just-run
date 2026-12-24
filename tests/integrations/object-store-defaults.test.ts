import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openObjectStore, selectObjectStore } from "../../plugins/object-store/defaults.ts";
import { localStore } from "../../plugins/object-store/local.ts";
import { prepareObjects } from "../../plugins/object-store/objects.ts";
import { localPaths } from "../../plugins/object-store/originals.ts";
import { binding, expires, jpeg } from "./object-store-fixture.ts";

async function setup(root: string) {
  const base = join(root, ".config/jr/settings/@just-run/object-store");
  await mkdir(base, { recursive: true });
  const data = { account: binding.OBJECT_STORE_ACCOUNT, bucket: binding.OBJECT_STORE_BUCKET, prefix: "files", scope: "one",
    index: join(root, "proof.sqlite"), root, credentials: { from: "work-r2" } };
  await writeFile(join(base, "settings.yaml"), JSON.stringify(data));
  await writeFile(join(root, ".config/jr/settings/.providers.yaml"), JSON.stringify({ providers: {
    "work-r2": { use: "fixture", with: { label: "test" }, allow: [
      { plugin: "@just-run/object-store", profile: "default", field: "credentials" },
    ] },
  } }));
  const context = { home: root, cwd: root, jrHome: join(root, "jr"), env: {} };
  const legacy = join(root, ".config/jr-object-store");
  return { base, data, context, legacy };
}

test("只使用 Settings；旧配置不能回退，命名配置与受信层隔离", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-defaults-"));
  const { base, data, context, legacy } = await setup(dir.path);
  await mkdir(legacy);
  const old = { ...binding, OBJECT_STORE_INDEX: data.index, OBJECT_STORE_ROOT: dir.path };
  await writeFile(join(legacy, "default.json"), JSON.stringify({ ...old, OBJECT_STORE_BUCKET: "old-default" }));
  await writeFile(join(legacy, "work.json"), JSON.stringify({ ...old, OBJECT_STORE_BUCKET: "old-work" }));
  const bucket = async (profile?: string) => (await selectObjectStore(profile, context)).target.bucket;
  const file = join(base, "settings.yaml");
  assert.equal(await bucket(), "fixture");
  await rename(file, file + ".saved");
  await assert.rejects(openObjectStore(undefined, context), /settings init <挂载名> --scope user 创建/);
  await writeFile(file, JSON.stringify(data));
  await mkdir(join(base, "profiles"));
  await assert.rejects(openObjectStore("work", context), /settings init <挂载名> --scope user --profile <配置名>/);
  const named = join(base, "profiles/work.yaml");
  await writeFile(named, "[");
  await assert.rejects(openObjectStore("work", context), /settings check <挂载名> --profile <配置名>/);
  await writeFile(named, JSON.stringify({ ...data, bucket: "work-bucket", index: "relative.sqlite" }));
  await assert.rejects(openObjectStore("work", context), /JR Settings.*index 绝对路径/);
  await writeFile(named, JSON.stringify({ ...data, bucket: "work-bucket", index: data.index + "\0" }));
  await assert.rejects(openObjectStore("work", context), /JR Settings.*index 绝对路径/);
  await writeFile(named, JSON.stringify({ ...data, bucket: "work-bucket" }));
  assert.equal(await bucket("work"), "work-bucket");
  assert.equal(await bucket(), "fixture");
  await assert.rejects(bucket("default"), /保留/);
  for (const name of ["../default", "", "a".repeat(65)]) await assert.rejects(bucket(name));
  await assert.rejects(selectObjectStore(undefined, { ...context, home: "untrusted" }), /绝对路径的用户目录/);
  await assert.rejects(selectObjectStore(undefined, { ...context, jrHome: "untrusted" }), /绝对路径 JR_HOME/);
  const directory = join(context.cwd, ".jr-settings/@just-run/object-store");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "settings.yaml"), "[");
  assert.equal(await bucket(), "fixture");
  const global = join(context.jrHome, "settings/@just-run/object-store");
  await mkdir(global, { recursive: true });
  await writeFile(join(global, "settings.yaml"), JSON.stringify(data));
  await writeFile(file, JSON.stringify({ bucket: "other-bucket" }));
  await assert.rejects(bucket(), /同一受信设置层/);
  await writeFile(file, "[");
  await assert.rejects(bucket(), /settings check <挂载名>/);
});

test("受信设置目录是链接时拒绝，不回退且不回显输入路径", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-untrusted-"));
  const marker = "synthetic-private-home";
  const { base, data, context, legacy } = await setup(join(dir.path, marker));
  await mkdir(legacy);
  await writeFile(join(legacy, "default.json"), JSON.stringify({ ...binding, OBJECT_STORE_INDEX: data.index }));
  const global = join(context.jrHome, "settings/@just-run/object-store");
  await mkdir(global, { recursive: true });
  await writeFile(join(global, "settings.yaml"), JSON.stringify(data));
  await rename(base, base + "-real");
  await symlink(base + "-real", base, "junction");
  await assert.rejects(openObjectStore(undefined, context), (error: unknown) => {
    assert.ok(error instanceof Error && /settings check <挂载名>/.test(error.message));
    assert.ok(!error.message.includes(marker) && error.cause === undefined);
    return true;
  });
});

test("批量惰性取钥、授权与本地命中；无真实网络", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-provider-"));
  const { context } = await setup(dir.path);
  await writeFile(join(dir.path, "a"), jpeg);
  await writeFile(join(dir.path, "b"), Buffer.from("another object"));
  let calls = 0;
  const providers = { fixture: async () => {
    calls++;
    return { accessKeyId: "synthetic-key", secretAccessKey: "synthetic-secret" };
  } };
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init?: RequestInit) => {
    requests++;
    const headers = { date: new Date().toUTCString(), "x-amz-expiration": 'expiry-date="' + new Date(Date.now() + 86_400_000).toUTCString() + '"' };
    return new Response(null, { status: init?.method === "HEAD" ? 404 : 200, headers });
  });
  const selected = await selectObjectStore(undefined, { ...context, providers });
  assert.equal(calls, 0);
  await assert.rejects(localStore(selected, t.signal).prepare({ paths: ["a", "not-present"] }), /第 2 .*不可读/);
  assert.equal(calls, 0);
  assert.equal(requests, 0);
  const receipt = await localStore(selected, t.signal).prepare({ paths: ["a", "b", "a"] });
  assert.equal(calls, 1);
  assert.equal(requests, 4);
  assert.deepEqual(receipt.objects[0], receipt.objects[2]);
  const client = await openObjectStore(undefined, { ...context, providers });
  assert.deepEqual((await client.prepare("a")).objects, [receipt.objects[0]]);
  assert.deepEqual(await localStore(selected, t.signal).prepare({ receipt }), {
    ...receipt, localHits: 2, confirmed: 0,
  });
  assert.equal(calls, 1);
  const link = await client.url({ objects: [receipt.objects[0]] });
  assert.ok(URL.parse(link)?.searchParams.get("X-Amz-Credential")?.startsWith("synthetic-key/"));
  assert.equal(calls, 2);
  await writeFile(join(dir.path, ".config/jr/settings/.providers.yaml"), JSON.stringify({ providers: {
    "work-r2": { use: "fixture", with: {}, allow: [] },
  } }));
  await assert.rejects(client.url({ objects: [receipt.objects[0]] }), /受信绑定与授权/);
  assert.equal(calls, 2);
  await assert.rejects(client.url({ objects: [receipt.objects[0]] }, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 2);
});

test("提供方结果无效、抛错或取消时不回显、不用备用身份、不发请求", { timeout: 10_000 }, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-provider-failure-"));
  const { context } = await setup(dir.path);
  await writeFile(join(dir.path, "a"), jpeg);
  const fakeEnv = { OBJECT_STORE_ACCESS_KEY_ID: "ignored-key", OBJECT_STORE_SECRET_ACCESS_KEY: "ignored-secret" };
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; return new Response(null, { status: 403 }); });
  let calls = 0;
  const open = (fixture: (signal?: AbortSignal) => unknown) => openObjectStore(undefined, { ...context, env: fakeEnv, providers: {
    fixture: (_, signal) => { calls++; return fixture(signal); },
  } });
  const secret = "synthetic-private-marker";
  const ready = await selectObjectStore(undefined, context);
  // 先用模拟确认给签名反例准备有效本地回执，不让网络路径掩盖取值错误。
  const receipt = await prepareObjects(await localPaths(["a"], dir.path), { confirm: async () => expires() },
    t.signal, ready.target);
  const rejected = (reason: RegExp) => (error: unknown) => {
    assert.ok(error instanceof Error && reason.test(error.message));
    assert.ok(!error.message.includes(secret) && error.cause === undefined);
    return true;
  };
  await assert.rejects((await open(() => { throw Error(secret); })).url(receipt), rejected(/受信绑定与授权/));
  for (const invalid of [
    () => ({ accessKeyId: secret, secretAccessKey: " " }),
    () => ({ get accessKeyId() { throw Error(secret); }, secretAccessKey: "not-used" }),
  ]) {
    const client = await open(invalid);
    await assert.rejects(client.url(receipt), rejected(/凭据无效/));
  }
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const client = await open(signal => { started.resolve(signal); return new Promise(() => {}); });
  const controller = new AbortController();
  const result = client.url(receipt, controller.signal);
  const providerSignal = await started.promise;
  controller.abort(Error(secret));
  await assert.rejects(result, (error: unknown) => {
    assert(error instanceof Error && error.name === "AbortError" && !error.message.includes(secret));
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.equal(providerSignal?.aborted, true);
  assert.equal(calls, 4);
  assert.equal(requests, 0);
});
