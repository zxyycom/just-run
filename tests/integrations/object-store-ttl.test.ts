import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { confirmedLinks, destination } from "../../plugins/extensions/object-store/access.ts";
import { confirmed, objectKey, openIndex, requireConfirmed } from "../../plugins/extensions/object-store/confirm.ts";
import { storage } from "../../plugins/extensions/object-store/r2.ts";
import { binding } from "./object-store-fixture.ts";

const item = { sha256: "a".repeat(64), size: 2_000_000, mediaType: "application/octet-stream" };

test("旧索引须重新确认；清理日期未知时按配置签发，确认仍有一小时时限", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-ttl-"));
  const file = join(dir.path, "index.sqlite");
  const config = destination({ ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_DEFAULT_TTL: "123s" });
  const { scope } = config;
  using old = new DatabaseSync(file);
  old.exec("CREATE TABLE confirmed (id TEXT PRIMARY KEY, checked_ms INTEGER, until_ms INTEGER)");
  const id = createHash("sha256").update(scope).update("\0").update(objectKey(item)).digest("hex");
  old.prepare("INSERT INTO confirmed VALUES (?, ?, ?)").run(id, Date.now() - 1000, Date.now() + 3_600_000);
  const index = openIndex(file, scope);
  try {
    assert.equal(confirmed(file, scope, [item]).length, 0);
    assert.equal(await index.ensure(objectKey(item), async () => null), "verified");
  } finally {
    index.close();
  }
  assert.equal(confirmed(file, scope, [item], 3600).length, 1);
  let ttl: number | undefined;
  await confirmedLinks([item], config, t.signal, "all", () => ({
    sign: (_, seconds) => { ttl = seconds; return "link"; },
  }));
  assert.equal(ttl, 123);
  now += 3_600_000;
  assert.equal(confirmed(file, scope, [item]).length, 0);
});

test("原生 fetch 流式 PUT 保留字节及长度；GET 只移交成功响应", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-put-"));
  const file = join(dir.path, "snapshot");
  const bytes = Buffer.alloc(item.size, 17);
  await writeFile(file, bytes);
  let mode = "put";
  let contentLength: string | undefined;
  const received = createHash("sha256");
  const server = createServer((req, res) => {
    if (req.method === "HEAD") { res.writeHead(404); res.end(); return; }
    if (req.method === "GET") { res.writeHead(mode === "denied" ? 403 : 200); res.end("payload"); return; }
    if (mode === "early") { res.writeHead(500); res.end(); return; }
    contentLength = req.headers["content-length"];
    req.on("data", chunk => { received.update(chunk); });
    req.on("end", () => { res.writeHead(200, { "x-amz-expiration": `expiry-date="${new Date(Date.now() + 3_600_000).toUTCString()}"` }); res.end(); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}`;
  const config = { endpoint, bucket: "bucket", prefix: "p", scope: "s" };
  const store = storage(config, path => `${endpoint}/bucket/${path}?X-Amz-Signature=test`, fetch);
  await store.confirm({ ...item, file }, t.signal);
  assert.equal(contentLength, String(item.size));
  assert.equal(received.digest("hex"), createHash("sha256").update(bytes).digest("hex"));
  mode = "early";
  await assert.rejects(store.confirm({ ...item, file }, t.signal), /PUT.*500/);
  mode = "read";
  const body = await store.read(item.sha256, t.signal);
  assert.equal(await new Response(body).text(), "payload");
  mode = "denied";
  await assert.rejects(store.read(item.sha256, t.signal), /GET.*403/);
});

test("流式 PUT 按已消费字节数采信 200，不等待 EOF 且提前响应后关闭上传", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-put-early-"));
  const file = join(dir.path, "snapshot");
  await writeFile(file, Buffer.alloc(item.size));
  const config = { endpoint: "https://fixture.invalid", bucket: "b", prefix: "p", scope: "s" };
  for (const complete of [false, true]) {
    let upload: AsyncIterator<Uint8Array> | undefined;
    let consumed = 0;
    let eof = false;
    let discarded = false;
    const methods: string[] = [];
    const store = storage(config, path => `${config.endpoint}/b/${path}?X-Amz-Signature=test`, async (_, init) => {
      methods.push(init.method!);
      if (init.method === "HEAD") return new Response(null, { status: 404 });
      upload = (init.body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
      do {
        const part = await upload.next();
        eof = part.done === true;
        if (part.done) break;
        consumed += part.value.byteLength;
      } while (complete && consumed < item.size);
      return new Response(new ReadableStream({ cancel() { discarded = true; } }), { headers: {
        date: new Date().toUTCString(),
        "x-amz-expiration": `expiry-date="${new Date(Date.now() + 3_600_000).toUTCString()}"`,
      } });
    });
    const pending = store.confirm({ ...item, file }, t.signal);
    if (complete) {
      assert.ok(await pending);
      assert.equal(consumed, item.size);
    } else {
      await assert.rejects(pending, /PUT.*未完整发送.*结果不明/);
      assert.ok(consumed > 0 && consumed < item.size);
    }
    assert.deepEqual(methods, ["HEAD", "PUT"]);
    assert.equal(eof, false);
    assert.equal((await upload?.next())?.done, true);
    assert.ok(discarded);
  }
});

test("GET 拒绝缺失或部分响应体，取消优先于晚到的成功响应", async t => {
  const config = { endpoint: "https://fixture.invalid", bucket: "b", prefix: "p", scope: "s" };
  const presign = (path: string) => `${config.endpoint}/b/${path}?X-Amz-Signature=test`;
  const empty = storage(config, presign, async () => new Response(null));
  await assert.rejects(empty.read(item.sha256, t.signal), /GET.*响应体缺失/);
  for (const [status, contentRange, aborted] of [[206, false, false], [200, true, false], [200, false, true]] as const) {
    const stop = new AbortController();
    let discarded = false;
    const store = storage(config, presign, async () => {
      if (aborted) stop.abort();
      return new Response(new ReadableStream({ cancel() { discarded = true; } }), {
        status, headers: contentRange ? { "content-range": "bytes 0-5/10" } : {},
      });
    });
    await assert.rejects(store.read(item.sha256, AbortSignal.any([t.signal, stop.signal])),
      aborted ? { name: "AbortError" } : /GET.*部分响应/);
    assert.ok(discarded);
  }
});

test("缺少期限可确认，已知期限只在出链时预留且复查无期限 PUT", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-unknown-"));
  const target = destination({ ...binding, OBJECT_STORE_INDEX: join(dir.path, "index"), OBJECT_STORE_DEFAULT_TTL: "1m" });
  const presign = (path: string) => `${target.endpoint}/${target.bucket}/${path}?X-Amz-Signature=test`;
  let calls = 0;
  const store = storage(target, presign, async (_, init) => {
    calls++;
    if (calls === 1) return new Response(null, { status: 404 });
    if (init.method === "PUT") return new Response(null, { status: 200 });
    return new Response(null, { headers: { "content-length": String(item.size), "content-type": item.mediaType } });
  });
  assert.equal(await store.confirm({ ...item, bytes: Buffer.alloc(item.size) }, t.signal), null);
  assert.equal(calls, 3);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const index = openIndex(target.file, target.scope);
  try {
    await index.ensure(objectKey(item), async () => now + 120_000);
  } finally {
    index.close();
  }
  assert.equal(confirmed(target.file, target.scope, [item], 60).length, 1);
  assert.equal(confirmed(target.file, target.scope, [item], 90).length, 0);
  assert.doesNotThrow(() => requireConfirmed(target.file, target.scope, [item], 89));
  assert.throws(() => requireConfirmed(target.file, target.scope, [item], 90), /清理时间不足.*缩短 ttl/);
  assert.throws(() => requireConfirmed(target.file, "other", [item], 90), /确认已失效.*resolve/);
  await assert.rejects(confirmedLinks([item], target, t.signal, "all", () => ({
    sign() { now += 30_000; return "link"; },
  })), /清理时间不足.*缩短 ttl/);
});

test("HEAD 区分未报告、无效及已过的清理日期", async t => {
  const now = Date.UTC(2026, 2, 1);
  t.mock.method(Date, "now", () => now);
  const config = { endpoint: "https://fixture.invalid", bucket: "b", prefix: "p", scope: "s" };
  const date = new Date(now).toUTCString();
  const later = new Date(now + 60_000).toUTCString();
  const inspect = (date: string | null, expiry: string | null) => storage(config,
    path => `${config.endpoint}/b/${path}?X-Amz-Signature=test`,
    async () => new Response(null, { headers: {
      "content-length": String(item.size), "content-type": item.mediaType,
      ...(date !== null ? { date } : {}),
      ...(expiry !== null ? { "x-amz-expiration": expiry } : {}),
    } })).inspect(item, t.signal);
  assert.equal(await inspect(null, null), null);
  assert.equal(await inspect(date, `expiry-date="${later}", rule-id="r"`), now + 59_000);
  await assert.rejects(inspect(null, `expiry-date="${later}"`), /缺少 Date/);
  await assert.rejects(inspect(new Date(now).toISOString(), null), /Date 格式无效/);
  await assert.rejects(inspect(date.replace(/^Sun/, "Mon"), null), /Date 格式无效/);
  await assert.rejects(inspect(new Date(now + 121_000).toUTCString(), null), /时钟偏差/);
  await assert.rejects(inspect(date, 'expiry-date="Sat, 29 Feb 2026 00:02:00 GMT"'), /清理日期格式无效/);
  await assert.rejects(inspect(date, `expiry-date="${later}", expiry-date="${later}"`), /清理日期格式无效/);
  await assert.rejects(inspect(date, `expiry-date="${date}"`), /清理期限已到/);
});
