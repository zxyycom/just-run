import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdtempDisposable, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { download } from "../../plugins/extensions/object-store/download.ts";
import { StorageError } from "../../plugins/extensions/object-store/r2.ts";

const bytes = Buffer.from("verified object bytes");
const info = { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mediaType: "application/octet-stream" };
function content(value = bytes) {
  return new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(value); controller.close(); },
  });
}

test("实际读回并校验后交付，已有目标不再发起读取", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  assert.deepEqual(await download(info, output, t.signal, async () => content()), { path: output, sha256: info.sha256, size: info.size });
  let called = false;
  await assert.rejects(download(info, output, t.signal, async () => { called = true; return content(); }), /目标已存在/);
  assert.equal(called, false);
  assert.deepEqual(await readFile(output), bytes);
  assert.deepEqual(await readdir(dir.path), ["copy"]);
});

test("下载器拒绝非本机绝对路径，不发起读取", async t => {
  let reads = 0;
  for (const output of ["relative", "//server/share/file", "\\\\server\\share\\file"]) {
    await assert.rejects(download(info, output, t.signal, async () => { reads++; return content(); }), /绝对新文件路径/);
  }
  assert.equal(reads, 0);
});

test("截断、同长度错内容和中途断流不交付且清理", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  const broken = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes.subarray(0, 5)); },
    pull(c) { c.error(Error("fixture-private")); },
  }, { highWaterMark: 0 });
  const cases = [
    [content(bytes.subarray(1)), /长度.*不符/],
    [content(Buffer.alloc(bytes.length, 1)), /摘要.*不符/],
    [broken, /对象读取.*失败/],
  ] as const;
  for (const [body, diagnostic] of cases) {
    await assert.rejects(download(info, output, t.signal, async () => body), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, diagnostic);
      assert.doesNotMatch(error.message, /fixture-private/);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.deepEqual(await readdir(dir.path), []);
  }
});

test("超长立即停止，临时文件清理不等待流源完成取消", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const release = Promise.withResolvers<void>();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes); c.enqueue(Buffer.from("x")); },
    cancel() { cancelled = true; return release.promise; },
  });
  const watchdog = new AbortController();
  const stop = new AbortController();
  const pending = download(info, join(dir.path, "copy"), AbortSignal.any([t.signal, stop.signal]), async () => body);
  try {
    await assert.rejects(Promise.race([
      pending,
      delay(2000, undefined, { signal: watchdog.signal }).then(() => assert.fail("流未完成取消时，取回应已失败")),
    ]), /长度超过回执/);
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
    assert.deepEqual(await readdir(dir.path), []);
  } finally {
    watchdog.abort();
    stop.abort();
    release.resolve();
    await pending.catch(() => {});
  }
});

test("下载期间竞争创建目标，保留竞争者内容", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  await assert.rejects(download(info, output, t.signal, async () => {
    await writeFile(output, "other");
    return content();
  }), /目标已存在/);
  assert.equal(await readFile(output, "utf8"), "other");
  assert.deepEqual(await readdir(dir.path), ["copy"]);
});

test("中途取消中断等待中的读取、释放流并清理", { timeout: 2000 }, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes); },
    pull(c) {
      controller.abort("fixture-private");
      // 仅在测试超时或结束时关闭，避免错误实现把主动结束当成取消。
      t.signal.addEventListener("abort", () => { if (!cancelled) c.close(); }, { once: true });
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const pending = download(info, output, controller.signal, async () => body);
  await assert.rejects(pending, { name: "AbortError", message: /^(?!.*fixture-private).*取消/ });
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
  assert.deepEqual(await readdir(dir.path), []);
});

test("请求错误脱敏，只保留适配器的诊断", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  const storage = new StorageError("安全诊断");
  await assert.rejects(download(info, output, t.signal, async () => { throw storage; }), error => error === storage);
  const PretendStorageError = class StorageError extends Error {};
  const untrusted = new PretendStorageError("fixture-private");
  await assert.rejects(download(info, output, t.signal, async () => { throw untrusted; }), (error: unknown) => {
    assert.ok(error instanceof Error && !error.message.includes("fixture-private") && error.cause === undefined);
    return true;
  });
  assert.deepEqual(await readdir(dir.path), []);
});

test("清理失败时明确说明未交付并提示检查目录", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  try {
    await assert.rejects(download(info, join(dir.path, "copy"), t.signal, async () => {
      await chmod(dir.path, 0o500);
      return content();
    }), /未交付.*清理失败/);
    const remaining = await readdir(dir.path);
    assert.equal(remaining.length, 1);
    assert.ok(!remaining.includes("copy"));
  } finally {
    await chmod(dir.path, 0o700);
  }
});
