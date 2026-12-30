import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { chmod, mkdtempDisposable, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { download } from "../../plugins/extensions/object-store/download.ts";

const bytes = Buffer.from("verified object bytes");
const info = { sha256: hash("sha256", bytes), size: bytes.length, mediaType: "application/octet-stream" };
function content(value = bytes) {
  return new Response(value).body!;
}

test("已有目标不读取远端，不覆盖原件", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  await writeFile(output, "original");
  let called = false;
  await assert.rejects(download(info, output, t.signal, async () => { called = true; return content(); }), /目标已存在/);
  assert.equal(called, false);
  assert.equal(await readFile(output, "utf8"), "original");
  assert.deepEqual(await readdir(dir.path), ["copy"]);
});

test("截断、同长度错内容和中途断流不交付且清理", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  const broken = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes.subarray(0, 5)); },
    pull(c) { c.error(Error("fixture-private")); },
  }, { highWaterMark: 0 });
  const cases = [
    // 实际摘要吻合，只有长度检查能识别少一字节。
    [{ ...info, size: bytes.length + 1 }, content(), /长度.*不符/],
    [info, content(Buffer.alloc(bytes.length, 1)), /摘要.*不符/],
    [info, broken, /对象读取.*失败/],
  ] as const;
  for (const [expected, body, diagnostic] of cases) {
    await assert.rejects(download(expected, output, t.signal, async () => body), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, diagnostic);
      assert.doesNotMatch(error.message, /fixture-private/);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(body.locked, false);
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
