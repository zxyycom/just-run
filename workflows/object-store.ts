import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openIndex, objectKey } from "../plugins/object-store/index/confirm.ts";
import { FileInputError } from "../plugins/object-store/originals.ts";
import { mediaType } from "../plugins/object-store/media.ts";
import { references } from "../plugins/object-store/references.ts";
import { linkReferences, objects, verifyReferences } from "../plugins/object-store/objects.ts";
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
  const id = objectKey(hash, png.length, "image/png");
  const index = openIndex(":memory:", config.scope, () => clock);
  const ok = async () => clock + 86_400_000;
  try {
    assert.equal(await index.ensure(id, ok), "verified");
    clock += 3_599_999;
    assert.equal(await index.ensure(id, ok), "local");
    clock++;
    await assert.rejects(index.ensure(id, async () => clock + 900_000));
    assert.equal(await index.ensure(id, ok), "verified");
    clock--;
    await assert.rejects(index.ensure(id, async () => { throw Error("lost"); }));
    assert.equal(await index.ensure(id, ok), "verified");
  } finally {
    index.close();
  }
});

function fixture(statuses: number[], headers: Record<string, string> = {}) {
  const methods: string[] = [];
  const client = storage(config, key => config.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture",
    async (_, init) => {
      methods.push(init.method!);
      if (init.method === "PUT") {
        assert.equal(new Headers(init.headers).get("If-None-Match"), "*");
        assert.deepEqual(init.body, png);
      }
      const status = statuses.shift();
      if (!status) throw Error("ack lost");
      return new Response(null, { status, headers: {
        "content-length": String(png.length), "content-type": "image/png", date: new Date().toUTCString(),
        "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '", rule-id="test"', ...headers,
      } });
    });
  const run = (signal = new AbortController().signal) => client.confirm(hash, png, signal, "image/png");
  return { run, methods };
}

test("404 才条件写，200 和 412 均复查；确认丢失后下一轮先查同键", async () => {
  for (const status of [200, 412]) {
    const { run, methods } = fixture([404, status, 200]);
    assert.ok(await run() > Date.now());
    assert.deepEqual(methods, ["HEAD", "PUT", "HEAD"]);
  }
  const { run, methods } = fixture([404, 0, 200]);
  await assert.rejects(run());
  await run();
  assert.deepEqual(methods, ["HEAD", "PUT", "HEAD"]);
});

test("取消、异常响应或元数据不符不能补传", async () => {
  const cancelled = fixture([404]);
  await assert.rejects(cancelled.run(AbortSignal.abort()));
  assert.deepEqual(cancelled.methods, []);
  for (const scenario of [fixture([403]), fixture([500]), fixture([200], { "content-length": "0" }),
    fixture([200], { "content-type": "application/octet-stream" }),
    fixture([200], { "x-amz-expiration": "" }), fixture([200], { date: new Date(0).toUTCString() })]) {
    await assert.rejects(scenario.run());
    assert.deepEqual(scenario.methods, ["HEAD"]);
  }
});

test("混合文件保留原件和顺序，同图只确认一次，按授权域隔离，过期不发链接", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "objects-media-"));
  t.after(() => dir.remove());
  const a = join(dir.path, "a.png");
  const b = join(dir.path, "b.jpg");
  await writeFile(a, png);
  await writeFile(b, jpeg);
  const job = objects([a, b, a]);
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
  assert.notEqual(destination({ ...binding, OBJECT_STORE_SCOPE: "other" }).scope, config.scope);
  assert.throws(() => destination({ ...binding, OBJECT_STORE_ACCOUNT: "bad" }));
  await assert.rejects(job.prepare({ confirm: async () => Date.now() + 60_000 }, t.signal, config));
});

test("文件重跑按原顺序核对版本，同名等长替换时整批在存储操作前停止", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "objects-version-"));
  t.after(() => dir.remove());
  const a = join(dir.path, "first.jpg"), b = join(dir.path, "second.jpg");
  const first = jpeg;
  const second = Buffer.from("ffd8ffe000104a4649460002ffd9", "hex");
  await writeFile(a, first);
  await writeFile(b, second);
  const files = [a, b, a];
  const expected = [first, second, first].map(data => createHash("sha256").update(data).digest("hex").toUpperCase());
  assert.deepEqual(objects(files, expected).summary, { files: 3, distinct: 2, bytes: first.length + second.length });
  for (const wrong of [expected.slice(0, 2), [...expected, expected[0]], ["z".repeat(64), ...expected.slice(1)],
    [expected[1], expected[0], expected[2]], [expected[0], expected[1], expected[1]]]) {
    assert.throws(() => objects(files, wrong), FileInputError);
  }
  await writeFile(b, first);
  assert.throws(() => objects(files, expected), /第 2 .*SHA-256/);
  await writeFile(b, second);
  const job = objects(files, expected);
  await writeFile(b, first);
  const confirmed: Buffer[] = [];
  const store: Pick<Store, "confirm"> = {
    confirm: async (_hash, data) => { confirmed.push(data); return expires(); },
  };
  await job.prepare(store, t.signal, { ...config, file: join(dir.path, "proof.sqlite") });
  assert.deepEqual(job.describe(config).map(item => item.sha256), expected.map(digest => digest.toLowerCase()));
  assert.equal(confirmed.length, 2);
  assert.ok(confirmed.some(data => data.equals(first)) && confirmed.some(data => data.equals(second)));
});

test("跨批出链仅首次查询并条件上传，每批重签，部分失败不签名", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "objects-store-"));
  t.after(() => dir.remove());
  const image = join(dir.path, "test.png");
  const other = join(dir.path, "other.jpg");
  await writeFile(image, png);
  await writeFile(other, jpeg);
  const calls: string[] = [];
  let stored = "", reads = 0;
  const dest = { ...config, file: join(dir.path, "proof.sqlite") };
  const client = storage(dest, (key, opts) => {
    const token = opts.method === "GET" ? ++reads : 0;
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
  const batch = objects([image, image]);
  await batch.prepare(client, t.signal, dest);
  const refs = batch.describe(dest);
  const first = await linkReferences(refs, client, t.signal, dest);
  const second = await linkReferences([refs[0]], client, t.signal, dest);
  assert.deepEqual(calls, ["HEAD", "PUT", "HEAD"]);
  assert.equal(first[0], first[1]);
  assert.notEqual(first[0], second[0]);
  stored = "";
  await assert.rejects(linkReferences(objects([image, other]).describe(dest), client, t.signal, dest), MissingObjectError);
  assert.deepEqual(calls, ["HEAD", "PUT", "HEAD", "HEAD"]);
  assert.equal(reads, 2);
});

test("批内等待期间旧确认越过签名截止时整批停止", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const dir = await mkdtempDisposable(join(tmpdir(), "object-time-"));
  t.after(() => dir.remove());
  const target = { ...config, file: join(dir.path, "proof.sqlite") };
  const a = join(dir.path, "one.bin"), b = join(dir.path, "two.bin");
  await writeFile(a, jpeg);
  await writeFile(b, png);
  await objects([a]).prepare({ confirm: async () => now + 16 * 60_000 }, t.signal, target);
  let signed = 0;
  const store = {
    inspect: async () => { now += 30_000; return expires(); },
    sign: () => { signed++; return ""; },
  };
  await assert.rejects(linkReferences(objects([a, b]).describe(target), store, t.signal, target), /expired/);
  assert.equal(signed, 0);
});

test("原件移走后按引用复用；过期只查远端，拒绝串域、类型篡改和不存在的对象", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-refs-"));
  t.after(() => dir.remove());
  const target = { ...config, file: join(dir.path, "index.sqlite") };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const source = join(dir.path, "source.bin");
  await writeFile(source, png);
  const batch = objects([source, source]);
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
  assert.throws(() => references({ objects: refs }, { ...target, scope: "other" }));
  assert.throws(() => references({ objects: [refs[0], { ...refs[0], size: 1 }] }, target));
  assert.deepEqual(methods, []);
  await assert.rejects(verify([{ ...refs[0], mediaType: "image/jpeg" }]));
  now += 3_600_000;
  assert.equal((await verify()).confirmed, 1);
  now += 3_600_000;
  status = 404;
  await assert.rejects(verify(), MissingObjectError);
  assert.deepEqual(methods, ["HEAD", "HEAD", "HEAD"]);
});

test("按引用交付须整批确认；按内容查找只签有效命中，同批去重", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-access-"));
  t.after(() => dir.remove());
  const file = join(dir.path, "index.sqlite");
  bind(t, { ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_ROOT: "" });
  const target = { ...config, file };
  const first = join(dir.path, "first.bin");
  const second = join(dir.path, "second.bin");
  await writeFile(first, png);
  await writeFile(second, jpeg);
  const receipt = { objects: objects([first, second, first]).describe(target) };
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
  await objects([first]).prepare(proof, t.signal, target);
  await assert.rejects(readLinks(receipt, t.signal, open), /resolve/);
  assert.equal(opens, 0);
  assert.equal(signs, 0);
  const firstRef = receipt.objects[0];
  const hits = await confirmedLinks(receipt.objects, destination(process.env), t.signal, "hits", open);
  assert.deepEqual([...hits], [[firstRef.sha256, "https://fixture.invalid/" + firstRef.sha256]]);
  assert.equal(signs, 1);
  await objects([second]).prepare(proof, t.signal, target);
  const links = await readLinks(receipt, t.signal, open);
  assert.deepEqual(links, receipt.objects.map(ref => "https://fixture.invalid/" + ref.sha256));
  assert.equal(signs, 3);
});
