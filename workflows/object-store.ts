import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openIndex, objectKey } from "../plugins/object-store/index/confirm.ts";
import { localBatch, localPaths } from "../plugins/object-store/originals.ts";
import { mediaType } from "../plugins/object-store/media.ts";
import { references } from "../plugins/object-store/references.ts";
import { linkReferences, prepareObjects, verifyReferences } from "../plugins/object-store/objects.ts";
import { MissingObjectError, storage, type Store } from "../plugins/object-store/r2.ts";
import { destination } from "../plugins/object-store/settings.ts";
import { confirmedLinks, readLinks } from "../plugins/object-store/access.ts";

const binding = {
  OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files",
  OBJECT_STORE_SCOPE: "one", OBJECT_STORE_INDEX: import.meta.filename + ".absent",
};
const config = { ...destination(binding), file: ":memory:" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const jpeg = Buffer.from("ffd8ffe000104a4649460001ffd9", "hex");
const hash = createHash("sha256").update(png).digest("hex");
const expires = () => Date.now() + 86_400_000;

function bind(t: TestContext, opts: Record<string, string>) {
  for (const [key, value] of Object.entries(opts)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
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

function fixture(statuses: number[], headers: Record<string, string> = {}) {
  const requests: { method: string; path: string }[] = [];
  const writes: { init: RequestInit; response?: Response }[] = [];
  const client = storage(config, key => config.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture",
    async (url, init) => {
      requests.push({ method: init.method!, path: new URL(url).pathname });
      const status = statuses.shift();
      if (status === 0 || status === undefined) {
        if (init.method === "PUT") writes.push({ init });
        throw Error("transport-detail");
      }
      const response = new Response(init.method === "PUT" ? "result" : null, { status, headers: {
        "content-length": String(png.length), "content-type": "image/png", date: new Date().toUTCString(),
        "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '", rule-id="test"', ...headers,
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

test("404 才条件写，200 和 412 均复查；确认丢失后下一轮先查同键", async () => {
  for (const status of [200, 412]) {
    const { run, expect } = fixture([404, status, 200]);
    assert.ok(await run() > Date.now());
    expect("HEAD", "PUT", "HEAD");
  }
  const { run, expect } = fixture([404, 0, 200]);
  await assert.rejects(run(), { message: "PUT 请求失败" });
  assert.ok(await run() > Date.now());
  expect("HEAD", "PUT", "HEAD");
});

test("取消、异常响应或元数据不符不能补传", async () => {
  const cancelled = fixture([404]);
  await assert.rejects(cancelled.run(AbortSignal.abort()), { name: "AbortError" });
  cancelled.expect();
  for (const scenario of [fixture([403]), fixture([500]), fixture([200], { "content-length": "0" }),
    fixture([200], { "content-type": "application/octet-stream" }),
    fixture([200], { "x-amz-expiration": "" }), fixture([200], { date: new Date(0).toUTCString() })]) {
    await assert.rejects(scenario.run(), /unconfirmed/);
    scenario.expect("HEAD");
  }
});

async function samples(root: string) {
  await writeFile(join(root, "a.bin"), png);
  await writeFile(join(root, "b.bin"), jpeg);
  return (...names: string[]) => prepareObjects(localPaths(names, root));
}

test("混合文件保留原始字节和顺序，重复内容只确认一次", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-media-"));
  const batch = await samples(dir.path);
  const job = batch("a.bin", "b.bin", "a.bin");
  assert.deepEqual(job.summary, { files: 3, distinct: 2, bytes: png.length + jpeg.length });
  const calls: string[] = [];
  const store: Pick<Store, "confirm"> = {
    confirm: async (_hash, data, _signal, mime) => {
      assert.deepEqual(data, mime === "image/png" ? png : jpeg);
      calls.push(mime);
      return expires();
    },
  };
  await job.prepare(store, t.signal, { ...config, file: join(dir.path, "proof.sqlite") });
  assert.deepEqual(calls.sort(), ["image/jpeg", "image/png"]);
  assert.deepEqual(job.describe(config).map(item => item.mediaType), ["image/png", "image/jpeg", "image/png"]);
});

test("文件重跑按原顺序核对版本，同名等长替换时整批在存储操作前停止", async t => {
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
  const read = (items: unknown[]) => localBatch({ files: items }, { OBJECT_STORE_ROOT: dir.path });
  assert.throws(() => read([{ path: a.path }]), /第 1 .*SHA-256/);
  assert.throws(() => read([{ ...a, sha256: "z".repeat(64) }]), /第 1 .*SHA-256/);
  assert.throws(() => read([...files.slice(0, 2), version(a.path, second)]), /第 3 .*SHA-256/);
  await writeFile(b, first);
  assert.throws(() => read(files), /第 2 .*SHA-256/);
  await writeFile(b, second);
  const job = prepareObjects(read(files));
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

test("跨批出链复用首次确认，每批重签 15 分钟链接，部分失败不签名", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-store-"));
  const from = await samples(dir.path);
  const calls: string[] = [];
  let stored = "";
  const lifetimes: number[] = [];
  const dest = { ...config, file: join(dir.path, "proof.sqlite") };
  const client = storage(dest, (key, opts) => {
    const token = opts.method === "GET" ? lifetimes.push(opts.expiresIn) : 0;
    return dest.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture" + token;
  }, async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(init.method!);
    if (init.method === "PUT") {
      assert.equal(stored, "");
      assert.deepEqual(init.body, png);
      stored = path;
      return new Response(null, { status: 200 });
    }
    if (!stored || path !== stored) return new Response(null, { status: stored ? 403 : 404 });
    return new Response(null, { headers: { "content-type": "image/png", "content-length": String(png.length),
      date: new Date().toUTCString(), "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '"' } });
  });
  const batch = from("a.bin", "a.bin");
  await batch.prepare(client, t.signal, dest);
  const refs = batch.describe(dest);
  const first = await linkReferences(refs, client, t.signal, dest);
  const second = await linkReferences([refs[0]], client, t.signal, dest);
  assert.deepEqual(calls, ["HEAD", "PUT", "HEAD"]);
  assert.equal(first[0], first[1]);
  assert.notEqual(first[0], second[0]);
  stored = "";
  await assert.rejects(linkReferences(from("a.bin", "b.bin").describe(dest), client, t.signal, dest), MissingObjectError);
  assert.deepEqual(calls, ["HEAD", "PUT", "HEAD", "HEAD"]);
  assert.deepEqual(lifetimes, [900, 900]);
});

test("批内等待期间旧确认越过签名截止时整批停止", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await using dir = await mkdtempDisposable(join(tmpdir(), "object-time-"));
  const target = { ...config, file: join(dir.path, "proof.sqlite") };
  const from = await samples(dir.path);
  await from("a.bin").prepare({ confirm: async () => now + 16 * 60_000 }, t.signal, target);
  let signed = 0;
  const store = {
    inspect: async () => { now += 30_000; return expires(); },
    sign: () => { signed++; return ""; },
  };
  await assert.rejects(linkReferences(from("a.bin", "b.bin").describe(target), store, t.signal, target), /expired/);
  assert.equal(signed, 0);
});

test("原件移走后按引用复用；过期只查远端，拒绝串域、类型篡改和不存在的对象", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-refs-"));
  const target = { ...config, file: join(dir.path, "index.sqlite") };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const source = join(dir.path, "source.bin");
  await writeFile(source, png);
  const batch = prepareObjects(localPaths(["source.bin", "source.bin"], dir.path));
  await batch.prepare({ confirm: async () => expires() }, t.signal, target);
  const refs = batch.describe(target);
  await unlink(source);
  const methods: string[] = [];
  let status = 200;
  const store = storage(target, key => target.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture", async (_, init) => {
    methods.push(init.method!);
    return new Response(null, { status, headers: {
      "content-type": "image/png", "content-length": String(png.length), date: new Date(now).toUTCString(),
      "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '"',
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
  bind(t, { ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_ROOT: "" });
  const target = { ...config, file };
  const from = await samples(dir.path);
  const receipt = { objects: from("a.bin", "b.bin", "a.bin").describe(target) };
  let opens = 0;
  let signs = 0;
  const open = async () => {
    opens++;
    return { sign(digest: string) {
      signs++;
      return "https://fixture.invalid/" + digest;
    } };
  };
  const proof = { confirm: async () => expires() };
  await from("a.bin").prepare(proof, t.signal, target);
  await assert.rejects(readLinks(receipt, t.signal, open), /resolve/);
  assert.equal(opens, 0);
  assert.equal(signs, 0);
  const firstRef = receipt.objects[0];
  const hits = await confirmedLinks(receipt.objects, destination(process.env), t.signal, "hits", open);
  assert.deepEqual([...hits], [[firstRef.sha256, "https://fixture.invalid/" + firstRef.sha256]]);
  assert.equal(signs, 1);
  await from("b.bin").prepare(proof, t.signal, target);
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
  const job = prepareObjects(localPaths(["one.png"], dir.path));
  await job.prepare({ confirm: async () => expires() }, t.signal, target);
  const [ref] = job.describe(target);
  const open = async () => ({ sign: () => "link" });
  await assert.rejects(confirmedLinks([ref, { ...ref, size: 1 }], target, t.signal, "hits", open), /冲突/);
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => {
    throw Error("internal-detail");
  }), { message: "无法打开对象签名器，请核对本机凭据和端点" });
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => ({
    sign() { throw Error("internal-detail"); },
  })), { message: "对象签名失败，请核对目标配置" });
  await assert.rejects(confirmedLinks([ref], target, t.signal, "hits", async () => {
    now += 3_600_000;
    return open();
  }), /失效/);
});
