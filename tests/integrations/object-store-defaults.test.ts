import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createObjectStore, destination, identify } from "../../plugins/extensions/object-store/access.ts";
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
  return { base, data, context };
}

test("命名配置不借用未命名设置，存储目标不拼接受信层或读取目录层", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-defaults-"));
  const { base, data, context } = await setup(dir.path);
  const bucket = async (profile?: string) => (await selectObjectStore(profile, context)).target.bucket;
  await mkdir(join(base, "profiles"));
  await assert.rejects(bucket("work"), /settings init .*--profile/);
  const named = join(base, "profiles/work.yaml");
  await writeFile(named, JSON.stringify({ ...data, bucket: "work-bucket" }));
  assert.equal(await bucket("work"), "work-bucket");
  await assert.rejects(bucket("default"), /保留/);
  await assert.rejects(bucket("../settings"), /profile/);
  await assert.rejects(selectObjectStore(undefined, { ...context, home: "untrusted" }), /绝对路径的用户目录/);
  await assert.rejects(selectObjectStore(undefined, { ...context, jrHome: "untrusted" }), /绝对路径 JR_HOME/);
  const directory = join(context.cwd, ".jr-settings/@just-run/object-store");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "settings.yaml"), "[");
  assert.equal(await bucket(), "fixture");
  const global = join(context.jrHome, "settings/@just-run/object-store");
  await mkdir(global, { recursive: true });
  await writeFile(join(global, "settings.yaml"), JSON.stringify(data));
  await writeFile(join(base, "settings.yaml"), JSON.stringify({ bucket: "other-bucket" }));
  await assert.rejects(bucket(), /同一受信设置层/);
});

test("受信设置目录是链接时拒绝，不回退且不回显输入路径", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-untrusted-"));
  const marker = "synthetic-private-home";
  const { base, data, context } = await setup(join(dir.path, marker));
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
  const explicit = createObjectStore({ ...data, ...auth, ...policy });
  assert.equal(seconds(await explicit.url(receipt, { ttl: "20m" })), "1200");
  // 余量已不足默认的 5 分钟；同一回执仍可以直接取回。
  const later = Date.now() + 36 * 60_000;
  t.mock.method(Date, "now", () => later);
  const beforeShortfall = calls;
  await assert.rejects(client.url(receipt), /缩短 ttl/);
  assert.equal(calls, beforeShortfall);
  const copy = join(dir.path, "copy");
  await assert.rejects(client.fetch(receipt, copy + "/."), /新文件路径/);
  await client.fetch(receipt, copy);
  assert.deepEqual(await readFile(copy), jpeg);
  assert.deepEqual(methods, ["HEAD", "GET"]);

  const smaller = { ...data, ...policy, maxBytes: jpeg.length - 1 };
  await writeFile(file, JSON.stringify(smaller));
  const before = calls;
  const limited = await openObjectStore(undefined, { ...context, providers });
  await assert.rejects(limited.prepare("a"), /maxBytes/);
  await assert.rejects(limited.fetch(receipt, join(dir.path, "next")), /maxBytes/);
  await assert.rejects(createObjectStore({ ...smaller, ...auth }).url(receipt), /maxBytes/);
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

test("CLI 取回只写本机新文件，GET 失败不泄露请求也不留下文件", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-output-"));
  const env = { ...binding, OBJECT_STORE_INDEX: join(dir.path, "unused.sqlite"),
    OBJECT_STORE_ACCESS_KEY_ID: "fixture", OBJECT_STORE_SECRET_ACCESS_KEY: "fixture" };
  const { prefix, scope } = destination(env);
  const item = identify(jpeg);
  const receipt = { objects: [{ ...item, key: `${prefix}/${scope}/${item.sha256}` }] };
  t.mock.property(process, "env", env);
  const get = t.mock.method(globalThis, "fetch", async () => new Response(jpeg));
  const cli = { command: "fetch", cwd: dir.path, stdin: () => Readable.from([JSON.stringify(receipt)]) };
  const cliFetch = (output: string) => fetchFile({ file: "-", env: true, output }, { cli, signal: t.signal });
  for (const output of ["new-dir/", "//127.0.0.1/share/file"]) {
    await assert.rejects(cliFetch(output), /新文件路径/);
  }
  assert.equal(get.mock.callCount(), 0);
  get.mock.mockImplementationOnce(async () => { throw Error("fixture-private"); });
  await assert.rejects(cliFetch(".copy"), (error: unknown) => {
    assert.ok(error instanceof Error && /GET.*请求失败/.test(error.message));
    assert.ok(!error.message.includes("fixture-private") && error.cause === undefined);
    return true;
  });
  assert.deepEqual(await readdir(dir.path), []);
  const copy = join(dir.path, ".copy");
  assert.deepEqual(await cliFetch(".copy"), { path: copy, sha256: item.sha256, size: item.size });
  assert.deepEqual(await readdir(dir.path), [".copy"]);
  assert.deepEqual(await readFile(copy), jpeg);
});

test("环境不能让默认时长超过授权上限，单次授权最多七天", () => {
  assert.throws(() => destination({ ...binding, OBJECT_STORE_DEFAULT_TTL: "2h", OBJECT_STORE_MAX_TTL: "1h" }), /defaultTTL.*maxTTL/);
  const { policy } = destination({ ...binding, OBJECT_STORE_MAX_TTL: "7d" });
  assert.equal(policy.linkSeconds("604800s"), 604_800);
  assert.throws(() => policy.linkSeconds("604801s"), /7d/);
});

test("按批惰性取钥并按对象键条件上传，命中不取钥，撤权后拒绝签名", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-provider-"));
  const { context } = await setup(dir.path);
  await writeFile(join(dir.path, "a"), jpeg);
  const other = Buffer.from("another object"); // 和 jpeg 等长，按对象键比对，不能只核对两份内容都发过。
  await writeFile(join(dir.path, "b"), other);
  let calls = 0;
  const providers = { fixture: async () => {
    calls++;
    return { accessKeyId: "synthetic-key", secretAccessKey: "synthetic-secret" };
  } };
  const uploads = new Map<string, { bytes: Buffer; type: string | null; condition: string | null }>();
  const requests = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.method === "HEAD") return new Response(null, { status: 404 });
    if (init.method === "PUT") {
      const headers = new Headers(init.headers);
      uploads.set(new URL(url).pathname, {
        bytes: Buffer.from(await new Response(init.body).arrayBuffer()),
        type: headers.get("Content-Type"), condition: headers.get("If-None-Match"),
      });
    }
    const headers = { date: new Date().toUTCString(), "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '"' };
    return new Response(null, { headers });
  });
  const selected = await selectObjectStore(undefined, { ...context, providers });
  assert.equal(calls, 0);
  await assert.rejects(localStore(selected, t.signal).prepare({ paths: ["a", "not-present"] }), /第 2 .*不可读/);
  assert.equal(calls, 0);
  assert.equal(requests.mock.callCount(), 0);
  const receipt = await localStore(selected, t.signal).prepare({ paths: ["a", "b", "a"] });
  assert.equal(calls, 1);
  assert.equal(requests.mock.callCount(), 4);
  const path = (bytes: Buffer) => "/fixture/files/" + selected.target.scope + "/" + hash("sha256", bytes);
  assert.deepEqual(uploads, new Map([
    [path(jpeg), { bytes: jpeg, type: "image/jpeg", condition: "*" }],
    [path(other), { bytes: other, type: "application/octet-stream", condition: "*" }],
  ]));
  assert.equal(receipt.confirmed, 2);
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
  await assert.rejects(client.url({ objects: [receipt.objects[0]] }, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 2);
  await writeFile(join(dir.path, ".config/jr/settings/.providers.yaml"), JSON.stringify({ providers: {
    "work-r2": { use: "fixture", with: {}, allow: [] },
  } }));
  await assert.rejects(client.url({ objects: [receipt.objects[0]] }), /受信绑定与授权/);
  assert.equal(calls, 2);
  assert.equal(requests.mock.callCount(), 4);
});

test("提供方结果无效、抛错或取消时不回显、不用备用身份、不发请求", { timeout: 10_000 }, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "oss-provider-failure-"));
  const { context } = await setup(dir.path);
  await writeFile(join(dir.path, "a"), jpeg);
  const fakeEnv = { OBJECT_STORE_ACCESS_KEY_ID: "ignored-key", OBJECT_STORE_SECRET_ACCESS_KEY: "ignored-secret" };
  t.mock.property(process, "env", fakeEnv);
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
  // 本地未命中本应发 HEAD，不能凭备用环境身份联网。
  await writeFile(join(dir.path, "missing"), "uncached");
  const invalid = await open(() => ({ accessKeyId: secret, secretAccessKey: " " }));
  await assert.rejects(invalid.prepare("missing"), rejected(/凭据无效/));
  const broken = await open(() => ({ get accessKeyId() { throw Error(secret); }, secretAccessKey: "not-used" }));
  await assert.rejects(broken.url(receipt), rejected(/凭据无效/));
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const pending = Promise.withResolvers<void>();
  const client = await open(signal => { started.resolve(signal); return pending.promise; });
  const controller = new AbortController();
  const result = client.url(receipt, controller.signal);
  const providerSignal = await started.promise;
  controller.abort(Error(secret));
  try {
    await assert.rejects(result, (error: unknown) => {
      assert(error instanceof Error && error.name === "AbortError" && !error.message.includes(secret));
      assert.equal(error.cause, undefined);
      return true;
    });
  } finally {
    pending.resolve();
  }
  assert.equal(providerSignal?.aborted, true);
  assert.equal(calls, 4);
  assert.equal(requests, 0);
});
