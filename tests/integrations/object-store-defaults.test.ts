import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { confirmedLinks, createObjectStore, destination, identify, readLinks } from "../../plugins/extensions/object-store/access.ts";
import { fetchFile, links } from "../../plugins/extensions/object-store/actions.ts";
import { openObjectStore, selectObjectStore } from "../../plugins/extensions/object-store/defaults.ts";
import { localStore } from "../../plugins/extensions/object-store/local.ts";
import { prepareObjects } from "../../plugins/extensions/object-store/objects.ts";
import { localPaths } from "../../plugins/extensions/object-store/snapshots.ts";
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

test("同一回执按设置、调用参数和剩余寿命出链，取回不受分享余量限制", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-policy-"));
  const { base, data, context } = await setup(dir.path);
  const file = join(base, "settings.yaml");
  const policy = { maxBytes: jpeg.length, defaultTTL: "5m", maxTTL: "3h" };
  await writeFile(file, JSON.stringify({ ...data, ...policy }));
  const auth = { accessKeyId: "fixture", secretAccessKey: "fixture" };
  let calls = 0;
  const providers = { fixture() { calls++; return auth; } };
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
    methods.push(init.method!);
    if (init.method === "GET") return new Response(jpeg);
    const expiresAt = new Date(Date.now() + 40 * 60_000).toUTCString();
    return new Response(null, { headers: {
      "content-type": "image/jpeg", "content-length": String(jpeg.length), date: new Date().toUTCString(),
      "x-amz-expiration": 'expiry-date="' + expiresAt + '"',
    } });
  });
  const client = await openObjectStore(undefined, { ...context, providers });
  await assert.rejects(client.share("missing", { ttl: "4h" }), /maxTTL=3h/);
  assert.equal(calls, 0);
  await writeFile(join(dir.path, "a"), jpeg);
  const receipt = await client.prepare("a");
  const seconds = (link: string) => URL.parse(link)?.searchParams.get("X-Amz-Expires");
  assert.equal(seconds(await client.url(receipt)), "300");
  assert.equal(seconds(await client.share("a", { ttl: "1s", signal: t.signal })), "1");
  const beforeShortfall = calls;
  await assert.rejects(client.url(receipt, { ttl: "2h" }), /缩短 ttl/);
  assert.equal(calls, beforeShortfall);
  const explicit = createObjectStore({ ...data, ...auth, ...policy });
  assert.equal(seconds(await explicit.url(receipt, { ttl: "20m" })), "1200");
  const copy = join(dir.path, "copy");
  await client.fetch(receipt, copy);
  assert.deepEqual(await readFile(copy), jpeg);
  assert.deepEqual(methods, ["HEAD", "GET"]);

  const smaller = { ...data, ...policy, maxBytes: jpeg.length - 1 };
  await writeFile(file, JSON.stringify(smaller));
  const before = calls;
  const limited = await openObjectStore(undefined, { ...context, providers });
  await assert.rejects(limited.prepare("a"), /maxBytes/);
  await assert.rejects(limited.fetch(receipt, copy), /maxBytes/);
  await assert.rejects(createObjectStore({ ...smaller, ...auth }).url(receipt), /maxBytes/);
  const env = { ...binding, OBJECT_STORE_INDEX: data.index, OBJECT_STORE_MAX_BYTES: String(smaller.maxBytes) };
  t.mock.property(process, "env", env);
  await assert.rejects(readLinks(receipt, t.signal), /maxBytes/);
  await assert.rejects(confirmedLinks([identify(jpeg)], destination(env), t.signal, "hits"), /maxBytes/);
  assert.equal(calls, before);
  assert.deepEqual(methods, ["HEAD", "GET"]);
});

test("CLI 先拒绝超限 ttl，不读取标准输入清单", async t => {
  let reads = 0;
  t.mock.property(process, "env", { ...binding, OBJECT_STORE_MAX_TTL: "1h" });
  await assert.rejects(links({ env: true, paths: ["-"], manifest: true, ttl: "2h" }, {
    signal: t.signal,
    cli: { command: "share", cwd: process.cwd(), stdin() { reads++; return Readable.from([]); } },
  }), /maxTTL=1h/);
  assert.equal(reads, 0);
});

test("CLI 和 Node 取回在归一化前拒绝目录意图，保留正常的新文件名", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-output-"));
  const { data } = await setup(dir.path);
  const auth = { accessKeyId: "fixture", secretAccessKey: "fixture" };
  const env = { ...binding, OBJECT_STORE_INDEX: data.index,
    OBJECT_STORE_ACCESS_KEY_ID: auth.accessKeyId, OBJECT_STORE_SECRET_ACCESS_KEY: auth.secretAccessKey };
  const { prefix, scope } = destination(env);
  const item = identify(jpeg);
  const receipt = { objects: [{ ...item, key: `${prefix}/${scope}/${item.sha256}` }] };
  const client = createObjectStore({ ...data, ...auth });
  t.mock.property(process, "env", env);
  const get = t.mock.method(globalThis, "fetch", async () => new Response(jpeg));
  const cli = { command: "fetch", cwd: dir.path, stdin: () => Readable.from([JSON.stringify(receipt)]) };
  const cliFetch = (output: string) => fetchFile({ file: "-", env: true, output }, { cli, signal: t.signal });
  const nodeFetch = (output: string) => client.fetch(receipt, `${dir.path}/${output}`);
  for (const take of [cliFetch, nodeFetch]) {
    for (const output of ["new-dir/", "new-dir/.", "not-here/new-dir/..", "bad\0name/../copy"]) {
      await assert.rejects(take(output), /新文件路径/);
    }
  }
  assert.equal(get.mock.callCount(), 0);
  assert.deepEqual(await readdir(dir.path), [".config"]);
  const copy = join(dir.path, ".copy");
  assert.deepEqual(await cliFetch(".copy"), { path: copy, sha256: item.sha256, size: item.size });
  assert.deepEqual(await readFile(copy), jpeg);
});

test("拒绝无效的部署策略，不因参数缺失或非法而绕过上限", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-invalid-"));
  const { base, data, context } = await setup(dir.path);
  for (const value of ["", "-1", "0", "1e2", "12.5", "9007199254740992"]) {
    assert.throws(() => destination({ ...binding, OBJECT_STORE_MAX_FILES: value }), /maxFiles/);
  }
  assert.throws(() => createObjectStore({ ...data, maxTTL: "8d" }), /7d/);
  const { policy } = destination({ ...binding, OBJECT_STORE_MAX_TTL: "7d" });
  assert.equal(policy.linkSeconds("604800s"), 604_800);
  assert.throws(() => policy.linkSeconds("604801s"), /7d/);
  await writeFile(join(base, "settings.yaml"), JSON.stringify({ ...data, defaultTTL: "2h", maxTTL: "1h" }));
  await assert.rejects(openObjectStore(undefined, context), /defaultTTL.*maxTTL/);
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
  await using batch = await localPaths(["a"], dir.path);
  const receipt = await prepareObjects(batch, { confirm: async () => expires() }, t.signal, ready.target);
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
