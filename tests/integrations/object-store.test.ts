import assert from "node:assert/strict";
import { hash as digest } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openIndex, objectKey } from "../../plugins/extensions/object-store/confirm.ts";
import { checkBatch } from "../../plugins/extensions/object-store/originals.ts";
import { references, type ObjectRef } from "../../plugins/extensions/object-store/references.ts";
import { verifyReferences } from "../../plugins/extensions/object-store/objects.ts";
import { MissingObjectError, storage } from "../../plugins/extensions/object-store/r2.ts";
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

test("索引命中不续期，满一小时、过清理期或时钟回拨后必须复查", async () => {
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
    clock += 930_000;
    assert.equal(await index.ensure(id, ok), "verified");
    clock--;
    await assert.rejects(index.ensure(id, async () => { throw Error("lost"); }), /lost/);
    assert.equal(await index.ensure(id, ok), "verified");
  } finally {
    index.close();
  }
});

// 状态码不带清理日期，传响应头表示 200；0 模拟响应丢失。
function fixture(...responses: (number | Record<string, string>)[]) {
  const requests: { method: string; path: string }[] = [];
  const writes: Response[] = [];
  const client = storage(config,
    key => config.endpoint + "/fixture/" + key + "?X-Amz-Signature=fixture",
    async (url, init) => {
      requests.push({ method: init.method!, path: new URL(url).pathname });
      const reply = responses.shift();
      const status = typeof reply === "object" ? 200 : reply;
      if (status === 0 || status === undefined) throw Error("transport-detail");
      const response = new Response(init.method === "PUT" ? "result" : null, { status, headers: {
        ...init.method === "HEAD" && { "content-length": String(png.length), "content-type": "image/png" },
        ...typeof reply === "object" && reply,
      } });
      if (init.method === "PUT") writes.push(response);
      return response;
    });
  const run = (signal = new AbortController().signal) => client.confirm({ ...pngInfo, bytes: png }, signal);
  function expect(...methods: string[]) {
    const path = "/fixture/files/" + config.scope + "/" + hash;
    assert.deepEqual(requests, methods.map(method => ({ method, path })));
    for (const response of writes) assert.ok(response.bodyUsed, "写入响应已释放");
  }
  return { run, expect, store: client };
}

test("404 后写入，期限可证时省去复查，证据不足或冲突必须复查", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const expiry = now + 16 * 60_000;
  const direct = fixture(404, { ...lifetime(expiry), date: new Date(now + 20_000).toUTCString() });
  const until = await direct.run();
  assert.ok(until !== null && until > now + 930_000 && until <= expiry - 20_000);
  direct.expect("HEAD", "PUT");
  const unknownExpiry = fixture(404, 200, 200);
  assert.equal(await unknownExpiry.run(), null);
  unknownExpiry.expect("HEAD", "PUT", "HEAD");
  const conflict = fixture(404, 412, 403);
  await assert.rejects(conflict.run(), /HEAD.*未获授权/);
  conflict.expect("HEAD", "PUT", "HEAD");
  const refused = fixture(404, 403);
  await assert.rejects(refused.run(), /PUT.*未获授权/);
  refused.expect("HEAD", "PUT");
});

test("写入结果不明时不重发，下一轮先查同键", async () => {
  for (const failure of [0, 500]) {
    const { run, expect } = fixture(404, failure, lifetime());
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
    [fixture({ "x-amz-expiration": "" }), /清理日期/],
    [fixture({ "x-amz-expiration": lifetime()["x-amz-expiration"] }), /缺少 Date/],
    [fixture({ date: new Date(0).toUTCString() }), /时钟偏差/],
    [fixture(lifetime(0)), /清理期限已到/],
  ] as const) {
    await assert.rejects(scenario.run(), reason);
    scenario.expect("HEAD");
  }
});

test("重复引用同一路径仍逐项核对版本，拒绝同名等长替换", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "objects-version-"));
  const file = join(dir.path, "source.bin");
  const expected = { path: "source.bin", sha256: jpegInfo.sha256.toUpperCase() };
  const files = [{ path: expected.path }, expected];
  const check = () => checkBatch({ files }, { OBJECT_STORE_ROOT: dir.path });
  await writeFile(file, jpeg);
  assert.deepEqual(await check(), { files: 2, distinct: 1, bytes: jpeg.length });
  await writeFile(file, Buffer.alloc(jpeg.length));
  await assert.rejects(check(), /第 2 .*SHA-256/);
});

async function seed(target: typeof config, item: ObjectRef, until: number | null = expires()) {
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

test("回执过期只查远端，拒绝串域、类型篡改和不存在的对象", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-refs-"));
  const target = { ...config, file: join(dir.path, "index.sqlite") };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await seed(target, pngRef);
  const refs = [pngRef, pngRef];
  const { store, expect } = fixture(200, 200, 404);
  const verify = (items = refs) => verifyReferences(references({ objects: items }, target), store, t.signal, target);
  const other = destination({ ...binding, OBJECT_STORE_SCOPE: "other" });
  assert.throws(() => references({ objects: refs }, other), /授权域/);
  assert.throws(() => references({ objects: [pngRef, { ...pngRef, size: 1 }] }, target), /冲突/);
  await assert.rejects(verify([{ ...pngRef, mediaType: "image/jpeg" }]), /HEAD.*元数据/);
  expect("HEAD");
  now += 3_600_000;
  assert.equal((await verify()).confirmed, 1);
  now += 3_600_000;
  await assert.rejects(verify(), MissingObjectError);
  expect("HEAD", "HEAD", "HEAD");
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
  // 上游未报告清理日期并不妨碍按有效确认出链。
  await seed(target, jpegRef, null);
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
});
