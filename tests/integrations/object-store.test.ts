import assert from "node:assert/strict";
import { hash as digest } from "node:crypto";
import { mkdtempDisposable, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openIndex, objectKey } from "../../plugins/extensions/object-store/confirm.ts";
import { checkBatch, type Original } from "../../plugins/extensions/object-store/originals.ts";
import { localBatch, localPaths } from "../../plugins/extensions/object-store/snapshots.ts";
import { mediaType } from "../../plugins/extensions/object-store/media.ts";
import { references, type ObjectRef } from "../../plugins/extensions/object-store/references.ts";
import { prepareObjects, verifyReferences } from "../../plugins/extensions/object-store/objects.ts";
import { MissingObjectError, storage, type Store } from "../../plugins/extensions/object-store/r2.ts";
import { destination } from "../../plugins/extensions/object-store/settings.ts";
import { confirmedLinks, readLinks } from "../../plugins/extensions/object-store/access.ts";
import { binding, expires, jpeg } from "./object-store-fixture.ts";

const config = { ...destination(binding), file: ":memory:" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const hash = digest("sha256", png);
const pngInfo = { sha256: hash, size: png.length, mediaType: "image/png" };
const jpegInfo = { sha256: digest("sha256", jpeg), size: jpeg.length, mediaType: "image/jpeg" };
const pngRef = { ...pngInfo, key: "files/" + config.scope + "/" + hash };
const jpegRef = { ...jpegInfo, key: "files/" + config.scope + "/" + jpegInfo.sha256 };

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
  let confirmations = 0;
  const id = objectKey(pngRef);
  const index = openIndex(":memory:", config.scope, () => clock);
  const ok = async () => { confirmations++; return clock + 86_400_000; };
  try {
    assert.equal(await index.ensure(id, ok), "verified");
    clock += 3_599_999;
    assert.equal(await index.ensure(id, ok), "local");
    assert.equal(confirmations, 1, "本地命中不能复查远端");
    clock++;
    assert.equal(await index.ensure(id, async () => clock + 930_000), "verified");
    assert.equal(index.has(id, clock), true);
    assert.equal(index.has(id, clock, 900), false);
    clock += 930_000;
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
  const signed: string[] = [];
  const requests: { method: string; path: string }[] = [];
  const writes: { init: RequestInit; response?: Response }[] = [];
  const client = storage(config,
    (key, { method }) => {
      signed.push(method);
      return config.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture";
    },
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
  const run = (signal = new AbortController().signal) => client.confirm({ ...pngInfo, bytes: png }, signal);
  function expect(...methods: string[]) {
    const path = "/fixture/files/" + config.scope + "/" + hash;
    assert.deepEqual(signed, methods);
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

test("404 才条件写；写入期限可证时省去复查，证据不足或冲突必须复查", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const expiry = now + 16 * 60_000;
  const direct = fixture(404, lifetime(expiry));
  const until = await direct.run();
  assert.ok(until !== null && until > now + 930_000 && until <= expiry);
  direct.expect("HEAD", "PUT");
  const raced = fixture(404, 412, 200);
  const verified = await raced.run();
  assert.ok(verified !== null && verified > now + 930_000);
  raced.expect("HEAD", "PUT", "HEAD");
  const conflict = fixture(404, 412, 403);
  await assert.rejects(conflict.run(), /HEAD.*未获授权/);
  conflict.expect("HEAD", "PUT", "HEAD");
  const refused = fixture(404, 403);
  await assert.rejects(refused.run(), /PUT.*未获授权/);
  refused.expect("HEAD", "PUT");
});

test("写入结果不明时不重发，下一轮先查同键", async () => {
  for (const failure of [0, 500]) {
    const { run, expect } = fixture(404, failure, 200);
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof Error && /PUT.*结果不明/.test(error.message) && !error.message.includes("transport-detail"));
      return true;
    });
    expect("HEAD", "PUT");
    const verified = await run();
    assert.ok(verified !== null && verified > Date.now());
    expect("HEAD", "PUT", "HEAD");
  }
});

test("取消、异常响应或元数据不符不能补传", async () => {
  const cancelled = fixture(404);
  await assert.rejects(cancelled.run(AbortSignal.abort()), { name: "AbortError" });
  cancelled.expect();
  for (const [scenario, reason] of [
    [fixture(403), /HEAD.*未获授权/], [fixture(500), /HEAD.*500/],
    [fixture({ "content-length": "1" }), /HEAD.*元数据/],
    [fixture({ "content-type": "application/octet-stream" }), /HEAD.*元数据/],
    [fixture({ "x-amz-expiration": "" }), /清理日期/],
    [fixture({ date: new Date(0).toUTCString() }), /时钟/],
  ] as const) {
    await assert.rejects(scenario.run(), reason);
    scenario.expect("HEAD");
  }
});

test("混合文件保留原始字节和顺序，重复内容只确认和签发一次", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-media-"));
  await writeFile(join(dir.path, "a.bin"), png);
  await writeFile(join(dir.path, "b.bin"), jpeg);
  await using batch = await localPaths(["a.bin", "b.bin", "a.bin"], dir.path);
  const calls: Original[] = [];
  const store: Pick<Store, "confirm"> = {
    confirm: async original => { calls.push(original); return expires(); },
  };
  const target = { ...config, file: join(dir.path, "proof.sqlite") };
  const { objects: refs, ...stats } = await prepareObjects(batch, store, t.signal, target);
  const snapshots = await Promise.all(calls.map(async original => ({
    sha256: original.sha256, size: original.size, mediaType: original.mediaType,
    bytes: "bytes" in original ? original.bytes : await readFile(original.file),
  })));
  assert.deepEqual(snapshots.sort((a, b) => a.size - b.size), [
    { ...jpegInfo, bytes: jpeg }, { ...pngInfo, bytes: png },
  ]);
  assert.deepEqual(refs, [pngRef, jpegRef, pngRef]);
  assert.deepEqual(stats, {
    files: 3, distinct: 2, bytes: png.length + jpeg.length, localHits: 0, confirmed: 2,
    keys: [pngRef.key, jpegRef.key, pngRef.key],
  });
  // 同一秒重复签发也可能得到相同链接，直接核对签名调用。
  const signed: string[] = [];
  await confirmedLinks(refs, target, t.signal, "all", () => ({
    sign(digest) { signed.push(digest); return "link"; },
  }));
  assert.deepEqual(signed.sort(), [hash, jpegRef.sha256].sort());
});

test("逐项核对原件版本，拒绝同名等长替换，上传使用核对时的快照", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-version-"));
  const b = join(dir.path, "second.jpg");
  const first = jpeg;
  const second = Buffer.from("ffd8ffe000104a4649460002ffd9", "hex");
  await writeFile(join(dir.path, "first.jpg"), first);
  await writeFile(b, second);
  const version = (path: string, data: Buffer) => ({
    path, sha256: digest("sha256", data).toUpperCase(),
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
  await using batch = await read(files);
  await writeFile(b, first);
  const confirmed: Buffer[] = [];
  const store: Pick<Store, "confirm"> = {
    confirm: async original => { confirmed.push("bytes" in original ? original.bytes : await readFile(original.file)); return expires(); },
  };
  const receipt = await prepareObjects(batch, store, t.signal, { ...config, file: join(dir.path, "proof.sqlite") });
  assert.deepEqual(receipt.objects.map(item => item.sha256), files.map(item => item.sha256.toLowerCase()));
  assert.equal(confirmed.length, 2);
  assert.ok(confirmed.some(data => data.equals(first)) && confirmed.some(data => data.equals(second)));
});

test("离线检查大小件交错时核对跨块尾部、按内容去重；取消仍保留原因", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-check-"));
  const bytes = Buffer.alloc(1024 * 1024 + 1);
  bytes[bytes.length - 1] = 1;
  await writeFile(join(dir.path, "first"), jpeg);
  await writeFile(join(dir.path, "data"), bytes);
  await writeFile(join(dir.path, "last"), jpeg);
  // 前两件已占满总量，最后一件路径不同，仍须核对内容后去重。
  const files = [
    { path: "first", sha256: jpegInfo.sha256 },
    { path: "data", sha256: digest("sha256", bytes) },
    { path: "last" },
  ];
  const env = { OBJECT_STORE_ROOT: dir.path };
  const total = bytes.length + jpeg.length;
  const limits = { maxFiles: 3, maxBytes: bytes.length, maxBatchBytes: total };
  const check = (signal?: AbortSignal) => checkBatch({ files }, env, signal, limits);
  assert.deepEqual(await check(), { files: 3, distinct: 2, bytes: total });
  const stop = new AbortController();
  const pending = check(stop.signal);
  stop.abort(Error("cancelled"));
  await assert.rejects(pending, error => error === stop.signal.reason);
  bytes[bytes.length - 1] = 2;
  await writeFile(join(dir.path, "data"), bytes);
  await assert.rejects(check(), /第 2 .*SHA-256/);
});

async function seed(target: typeof config, item: ObjectRef, until = expires()) {
  const index = openIndex(target.file, target.scope);
  try {
    await index.ensure(objectKey(item), async () => until);
  } finally {
    index.close();
  }
}

test("批内等待期间对象到期时整批停止", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await using dir = await mkdtempDisposable(join(tmpdir(), "object-time-"));
  const target = { ...config, file: join(dir.path, "proof.sqlite") };
  await seed(target, pngRef, now + 20_000);
  const refs = references({ objects: [pngRef, jpegRef] }, target);
  const store = {
    inspect: async () => { now += 30_000; return expires(); },
  };
  await assert.rejects(verifyReferences(refs, store, t.signal, target), /批处理期间失效/);
  // 整批失败仍应保留刚取得的另一项确认。
  const retry = references({ objects: [jpegRef] }, target);
  assert.equal((await verifyReferences(retry, store, t.signal, target)).localHits, 1);
});

test("原件移走后按引用复用；过期只查远端，拒绝串域、类型篡改和不存在的对象", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-refs-"));
  const target = { ...config, file: join(dir.path, "index.sqlite") };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const source = join(dir.path, "source.bin");
  await writeFile(source, png);
  await using batch = await localPaths(["source.bin", "source.bin"], dir.path);
  const { objects: refs } = await prepareObjects(batch, { confirm: async () => expires() }, t.signal, target);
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
  assert.throws(() => references({ objects: [refs[0], { ...refs[0], size: 1 }] }, target), /冲突/);
  assert.deepEqual(methods, []);
  await assert.rejects(verify([{ ...refs[0], mediaType: "image/jpeg" }]), /HEAD.*元数据/);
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
  const receipt = { objects: [pngRef, jpegRef, pngRef] };
  let opens = 0;
  let signs = 0;
  const open = async () => {
    opens++;
    return { async sign(digest: string) {
      signs++;
      return "https://fixture.invalid/" + digest;
    } };
  };
  await seed(target, pngRef);
  for (const change of [
    { OBJECT_STORE_ACCOUNT: "b".repeat(32) }, { OBJECT_STORE_BUCKET: "other" },
    { OBJECT_STORE_PREFIX: "other" }, { OBJECT_STORE_SCOPE: "other" },
  ]) {
    const other = destination({ ...env, ...change });
    assert.equal((await confirmedLinks(receipt.objects, other, t.signal, "hits", open)).size, 0);
  }
  await assert.rejects(readLinks(receipt, t.signal, open), /resolve/);
  assert.equal(opens, 0);
  assert.equal(signs, 0);
  const hits = await confirmedLinks(receipt.objects, destination(process.env), t.signal, "hits", open);
  assert.deepEqual([...hits], [[hash, "https://fixture.invalid/" + hash]]);
  assert.equal(signs, 1);
  await seed(target, jpegRef);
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
  const ref = pngRef;
  await seed(target, ref);
  let signs = 0;
  const open = async () => ({ sign() { signs++; return "link"; } });
  await assert.rejects(confirmedLinks([ref, { ...ref, size: 1 }], target, t.signal, "hits", open), /冲突/);
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => {
    throw Error("internal-detail");
  }), { message: /^(?!.*internal-detail).*打开.*签名器/ });
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => ({
    async sign() { throw Error("internal-detail"); },
  })), { message: /^(?!.*internal-detail).*签名失败/ });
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
