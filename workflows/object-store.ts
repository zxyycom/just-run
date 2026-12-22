import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openIndex, objectKey } from "../plugins/object-store/confirm.ts";
import { checkBatch, localBatch, localPaths } from "../plugins/object-store/originals.ts";
import { mediaType } from "../plugins/object-store/media.ts";
import { references } from "../plugins/object-store/references.ts";
import { prepareObjects, signConfirmed, verifyReferences } from "../plugins/object-store/objects.ts";
import { MissingObjectError, storage, type Store } from "../plugins/object-store/r2.ts";
import { destination } from "../plugins/object-store/settings.ts";
import { confirmedLinks, createObjectStore, readLinks } from "../plugins/object-store/access.ts";

const binding = {
  OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files",
  OBJECT_STORE_SCOPE: "one", OBJECT_STORE_INDEX: import.meta.filename + ".absent",
};
const config = { ...destination(binding), file: ":memory:" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const jpeg = Buffer.from("ffd8ffe000104a4649460001ffd9", "hex");
const hash = createHash("sha256").update(png).digest("hex");
const expires = () => Date.now() + 86_400_000;

function lifetime(until = expires()) {
  return {
    date: new Date(Date.now()).toUTCString(),
    "x-amz-expiration": 'expiry-date="' + new Date(until).toUTCString() + '", rule-id="test"',
  };
}

test("按文件内容识别类型，未知内容保留为二进制", () => {
  assert.equal(mediaType(Buffer.from("%PDF-1.7")), "application/pdf");
  assert.equal(mediaType(Buffer.from("fLaC00000000")), "audio/flac");
  assert.equal(mediaType(Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64")), "image/webp");
  const wav = Buffer.alloc(44);
  wav.write("RIFF");
  wav.writeUInt32LE(36, 4);
  wav.write("WAVE", 8);
  assert.equal(mediaType(wav), "audio/wav");
  assert.equal(mediaType(wav.subarray(0, 43)), "application/octet-stream");
  assert.equal(mediaType(png.subarray(0, -1)), "application/octet-stream");
  assert.equal(mediaType(Buffer.from([0])), "application/octet-stream");
});

test("共享索引一小时内命中不续期；期限不足、确认失败和时钟回拨后必须复查", async () => {
  let clock = 1_000;
  const id = objectKey({ sha256: hash, size: png.length, mediaType: "image/png" });
  const index = openIndex(":memory:", config.scope, () => clock);
  const ok = async () => clock + 86_400_000;
  try {
    assert.equal(await index.ensure(id, ok), "verified");
    clock += 3_599_999;
    assert.equal(await index.ensure(id, ok), "local");
    clock++;
    await assert.rejects(index.ensure(id, async () => clock + 930_000), /lifetime/);
    assert.equal(await index.ensure(id, ok), "verified");
    clock--;
    await assert.rejects(index.ensure(id, async () => { throw Error("lost"); }), /lost/);
    assert.equal(await index.ensure(id, ok), "verified");
  } finally {
    index.close();
  }
});

// 传状态码，或对该次 200 回包单独覆盖响应头；0 模拟响应丢失。
function fixture(...responses: (number | Record<string, string>)[]) {
  const requests: { method: string; path: string }[] = [];
  const writes: { init: RequestInit; response?: Response }[] = [];
  const client = storage(config, key => config.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture",
    async (url, init) => {
      requests.push({ method: init.method!, path: new URL(url).pathname });
      const reply = responses.shift();
      const status = typeof reply === "object" ? 200 : reply;
      if (status === 0 || status === undefined) {
        if (init.method === "PUT") writes.push({ init });
        throw Error("transport-detail");
      }
      const response = new Response(init.method === "PUT" ? "result" : null, { status, headers: {
        ...lifetime(),
        ...init.method === "HEAD" && { "content-length": String(png.length), "content-type": "image/png" },
        ...typeof reply === "object" && reply,
      } });
      if (init.method === "PUT") writes.push({ init, response });
      return response;
    });
  const run = (signal = new AbortController().signal) => client.confirm(hash, png, signal, "image/png");
  function expect(...methods: string[]) {
    const path = "/fixture/files/" + config.scope + "/" + hash;
    assert.deepEqual(requests, methods.map(method => ({ method, path })));
    // 断言留在替身外，避免请求层的错误映射掩盖失败。
    for (const { init, response } of writes) {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("If-None-Match"), "*");
      assert.equal(headers.get("Content-Type"), "image/png");
      assert.deepEqual(init.body, png);
      if (response) assert.ok(response.bodyUsed, "写入响应已释放");
    }
  }
  return { run, expect };
}

test("404 才条件写；写入期限可证时省去复查，证据不足或冲突必须复查", async () => {
  const direct = fixture(404, 200);
  assert.ok(await direct.run() > Date.now() + 930_000);
  direct.expect("HEAD", "PUT");
  for (const { run, expect } of [
    fixture(404, 412, 200),
    fixture(404, { "x-amz-expiration": "" }, 200),
    fixture(404, lifetime(Date.now() + 900_000), 200),
    fixture(404, { date: new Date(0).toUTCString() }, 200),
  ]) {
    assert.ok(await run() > Date.now() + 930_000);
    expect("HEAD", "PUT", "HEAD");
  }
  const conflict = fixture(404, 412, 403);
  await assert.rejects(conflict.run(), /unconfirmed/);
  conflict.expect("HEAD", "PUT", "HEAD");
});

test("写入响应丢失时不重发，下一轮先查同键", async () => {
  const { run, expect } = fixture(404, 0, 200);
  await assert.rejects(run(), { message: "PUT 请求失败" });
  expect("HEAD", "PUT");
  assert.ok(await run() > Date.now());
  expect("HEAD", "PUT", "HEAD");
});

test("取消、异常响应或元数据不符不能补传", async () => {
  const cancelled = fixture(404);
  await assert.rejects(cancelled.run(AbortSignal.abort()), { name: "AbortError" });
  cancelled.expect();
  for (const scenario of [fixture(403), fixture(500), fixture({ "content-length": "0" }),
    fixture({ "content-type": "application/octet-stream" }),
    fixture({ "x-amz-expiration": "" }), fixture({ date: new Date(0).toUTCString() })]) {
    await assert.rejects(scenario.run(), /unconfirmed/);
    scenario.expect("HEAD");
  }
});

async function samples(root: string) {
  await writeFile(join(root, "a.bin"), png);
  await writeFile(join(root, "b.bin"), jpeg);
  return async (...names: string[]) => prepareObjects(await localPaths(names, root));
}

test("混合文件保留原始字节和顺序，重复内容只确认和签发一次", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-media-"));
  const batch = await samples(dir.path);
  const job = await batch("a.bin", "b.bin", "a.bin");
  assert.deepEqual(job.summary, { files: 3, distinct: 2, bytes: png.length + jpeg.length });
  const calls: string[] = [];
  const store: Pick<Store, "confirm"> = {
    confirm: async (_hash, data, _signal, mime) => {
      assert.deepEqual(data, mime === "image/png" ? png : jpeg);
      calls.push(mime);
      return expires();
    },
  };
  const target = { ...config, file: join(dir.path, "proof.sqlite") };
  await job.prepare(store, t.signal, target);
  assert.deepEqual(calls.sort(), ["image/jpeg", "image/png"]);
  const refs = job.describe(target);
  assert.deepEqual(refs.map(item => item.mediaType), ["image/png", "image/jpeg", "image/png"]);
  // 同一秒重复签发也可能得到相同链接，直接核对签名调用。
  const signed: string[] = [];
  await signConfirmed(refs, { sign(digest) { signed.push(digest); return "link"; } }, t.signal, target);
  assert.deepEqual(signed.sort(), [hash, createHash("sha256").update(jpeg).digest("hex")].sort());
});

test("逐项核对原件版本，拒绝同名等长替换，上传使用核对时的快照", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-version-"));
  const b = join(dir.path, "second.jpg");
  const first = jpeg;
  const second = Buffer.from("ffd8ffe000104a4649460002ffd9", "hex");
  await writeFile(join(dir.path, "first.jpg"), first);
  await writeFile(b, second);
  const version = (path: string, data: Buffer) => ({
    path, sha256: createHash("sha256").update(data).digest("hex").toUpperCase(),
  });
  const a = version("first.jpg", first);
  const files = [a, version("second.jpg", second), a];
  const env = { OBJECT_STORE_ROOT: dir.path };
  const read = (items: unknown[]) => localBatch({ files: items }, env);
  await assert.rejects(read([{ ...a, sha256: "z".repeat(64) }]), /第 1 .*SHA-256/);
  await assert.rejects(read([{ path: a.path }, files[1], version(a.path, second)]), /第 3 .*SHA-256/);
  await writeFile(b, first);
  await assert.rejects(read(files), /第 2 .*SHA-256/);
  await writeFile(b, second);
  const job = prepareObjects(await read(files));
  await writeFile(b, first);
  const confirmed: Buffer[] = [];
  const store: Pick<Store, "confirm"> = {
    confirm: async (_hash, data) => { confirmed.push(data); return expires(); },
  };
  await job.prepare(store, t.signal, { ...config, file: join(dir.path, "proof.sqlite") });
  assert.deepEqual(job.describe(config).map(item => item.sha256), files.map(item => item.sha256.toLowerCase()));
  assert.equal(confirmed.length, 2);
  assert.ok(confirmed.some(data => data.equals(first)) && confirmed.some(data => data.equals(second)));
});

test("离线检查核对多兆文件尾部；开始后取消仍保留取消原因", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-check-"));
  const bytes = Buffer.alloc(2_500_000);
  bytes[bytes.length - 1] = 1;
  await writeFile(join(dir.path, "data"), bytes);
  const input = { files: [{ path: "data", sha256: createHash("sha256").update(bytes).digest("hex") }] };
  const env = { OBJECT_STORE_ROOT: dir.path };
  assert.deepEqual(await checkBatch(input, env), { files: 1, distinct: 1, bytes: bytes.length });
  const stop = new AbortController();
  const pending = checkBatch(input, env, stop.signal);
  stop.abort(Error("cancelled"));
  await assert.rejects(pending, error => error === stop.signal.reason);
  bytes[bytes.length - 1] = 2;
  await writeFile(join(dir.path, "data"), bytes);
  await assert.rejects(checkBatch(input, env), /第 1 .*SHA-256/);
});

test("Node 一步交付：条件写入后准备命中，移走原件仍按回执签发 15 分钟链接", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-store-"));
  const source = join(dir.path, "a.bin");
  await writeFile(source, png);
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    requests.push(request);
    return request.method === "HEAD" ? new Response(null, { status: 404 }) : new Response(null, { headers: lifetime() });
  });
  const options = {
    account: binding.OBJECT_STORE_ACCOUNT, bucket: "fixture", prefix: "files", scope: "one",
    root: dir.path, index: join(dir.path, "proof.sqlite"), accessKeyId: randomUUID(), secretAccessKey: randomUUID(),
  };
  // 进程也有一对测试凭据：客户端显式提供时不应混用或回退。
  t.mock.property(process, "env", { OBJECT_STORE_ACCESS_KEY_ID: randomUUID(), OBJECT_STORE_SECRET_ACCESS_KEY: randomUUID() });
  const client = createObjectStore(options);
  const shared = await client.share("a.bin");
  const receipt = await client.prepare({ path: "a.bin", sha256: hash });
  const text = JSON.stringify(receipt);
  assert.ok([options.accessKeyId, options.secretAccessKey, "X-Amz-"].every(mark => !text.includes(mark)));
  assert.partialDeepStrictEqual(receipt, { localHits: 1, confirmed: 0, objects: [{ sha256: hash }] });
  await unlink(source);
  const linked = await client.url(receipt);
  assert.deepEqual(requests.map(r => r.method), ["HEAD", "PUT"]);
  for (const value of [shared, linked, ...requests.map(r => r.url)]) {
    assert.ok(URL.canParse(value));
    const url = new URL(value);
    assert.ok(url.origin === config.endpoint && url.pathname === "/fixture/files/" + config.scope + "/" + hash);
    assert.ok(url.searchParams.get("X-Amz-Credential")?.startsWith(options.accessKeyId + "/"));
    assert.ok(url.searchParams.get("X-Amz-Signature"));
    assert.ok(!value.includes(options.secretAccessKey));
  }
  for (const value of [shared, linked]) assert.equal(new URL(value).searchParams.get("X-Amz-Expires"), "900");
  const signed = new URL(requests[1].url).searchParams.get("X-Amz-SignedHeaders")?.split(";");
  assert.ok(signed?.includes("if-none-match") && signed.includes("content-type"));
  await assert.rejects(async () => createObjectStore({ ...options, secretAccessKey: undefined }).url(receipt), /凭据/);
  const empty = createObjectStore({ ...options, index: join(dir.path, "empty.sqlite") });
  await assert.rejects(empty.url(receipt), /缺失/);
  assert.deepEqual(requests.map(r => r.method), ["HEAD", "PUT", "HEAD"]);
});

test("批内等待期间旧确认越过签名截止时整批停止", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await using dir = await mkdtempDisposable(join(tmpdir(), "object-time-"));
  const target = { ...config, file: join(dir.path, "proof.sqlite") };
  const from = await samples(dir.path);
  const prior = await from("a.bin");
  await prior.prepare({ confirm: async () => now + 16 * 60_000 }, t.signal, target);
  const refs = (await from("a.bin", "b.bin")).describe(target);
  const store = {
    inspect: async () => { now += 30_000; return expires(); },
  };
  await assert.rejects(verifyReferences(refs, store, t.signal, target), /expired/);
});

test("原件移走后按引用复用；过期只查远端，拒绝串域、类型篡改和不存在的对象", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-refs-"));
  const target = { ...config, file: join(dir.path, "index.sqlite") };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const source = join(dir.path, "source.bin");
  await writeFile(source, png);
  const batch = prepareObjects(await localPaths(["source.bin", "source.bin"], dir.path));
  await batch.prepare({ confirm: async () => expires() }, t.signal, target);
  const refs = batch.describe(target);
  await unlink(source);
  const methods: string[] = [];
  let status = 200;
  const store = storage(target, key => target.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture", async (_, init) => {
    methods.push(init.method!);
    return new Response(null, { status, headers: {
      "content-type": "image/png", "content-length": String(png.length), ...lifetime(),
    } });
  });
  const verify = (items = refs) => verifyReferences(references({ objects: items }, target), store, t.signal, target);
  assert.equal((await verify()).localHits, 1);
  const other = destination({ ...binding, OBJECT_STORE_SCOPE: "other" });
  assert.throws(() => references({ objects: refs }, other), /授权域/);
  assert.throws(() => references({ objects: [refs[0], { ...refs[0], size: 1 }] }, target));
  assert.deepEqual(methods, []);
  await assert.rejects(verify([{ ...refs[0], mediaType: "image/jpeg" }]), /unconfirmed/);
  assert.deepEqual(methods, ["HEAD"]);
  now += 3_600_000;
  assert.equal((await verify()).confirmed, 1);
  now += 3_600_000;
  status = 404;
  await assert.rejects(verify(), MissingObjectError);
  assert.deepEqual(methods, ["HEAD", "HEAD", "HEAD"]);
});

test("按引用交付须整批确认；按内容查找只签有效命中，同批去重", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-access-"));
  const file = join(dir.path, "index.sqlite");
  const env = { ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_ROOT: "" };
  t.mock.property(process, "env", env);
  const target = { ...config, file };
  const from = await samples(dir.path);
  const a = await from("a.bin");
  const b = await from("b.bin");
  const [firstRef] = a.describe(target);
  const receipt = { objects: [firstRef, ...b.describe(target), firstRef] };
  let opens = 0;
  let signs = 0;
  const open = async () => {
    opens++;
    return { async sign(digest: string) {
      signs++;
      return "https://fixture.invalid/" + digest;
    } };
  };
  const proof = { confirm: async () => expires() };
  await a.prepare(proof, t.signal, target);
  const other = destination({ ...env, OBJECT_STORE_SCOPE: "other" });
  assert.equal((await confirmedLinks(receipt.objects, other, t.signal, "hits", open)).size, 0);
  await assert.rejects(readLinks(receipt, t.signal, open), /resolve/);
  assert.equal(opens, 0);
  assert.equal(signs, 0);
  const hits = await confirmedLinks(receipt.objects, destination(process.env), t.signal, "hits", open);
  assert.deepEqual([...hits], [[firstRef.sha256, "https://fixture.invalid/" + firstRef.sha256]]);
  assert.equal(signs, 1);
  await b.prepare(proof, t.signal, target);
  const links = await readLinks(receipt, t.signal, open);
  assert.deepEqual(links, receipt.objects.map(ref => "https://fixture.invalid/" + ref.sha256));
  assert.equal(signs, 3);
});

test("受信发送端拒绝同摘要冲突，等待签名器后复查期限，失败只报告阶段", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-sign-"));
  const file = join(dir.path, "proof.sqlite");
  const target = { ...config, file };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await writeFile(join(dir.path, "one.png"), png);
  const job = prepareObjects(await localPaths(["one.png"], dir.path));
  await job.prepare({ confirm: async () => expires() }, t.signal, target);
  const [ref] = job.describe(target);
  let signs = 0;
  const open = async () => ({ sign() { signs++; return "link"; } });
  await assert.rejects(confirmedLinks([ref, { ...ref, size: 1 }], target, t.signal, "hits", open), /冲突/);
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => {
    throw Error("internal-detail");
  }), { message: "无法打开对象签名器，请核对本机凭据和端点" });
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => ({
    async sign() { throw Error("internal-detail"); },
  })), { message: "对象签名失败，请核对目标配置" });
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => {
    now += 3_600_000;
    return open();
  }), /失效/);
  assert.equal(signs, 0);
  now -= 3_600_000;
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => ({
    async sign() { now += 3_600_000; return "link"; },
  })), /失效/);
});
