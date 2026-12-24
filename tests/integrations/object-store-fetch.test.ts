import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdtempDisposable, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { download } from "../../plugins/object-store/download.ts";
import { MissingObjectError, StorageError } from "../../plugins/object-store/r2.ts";

const bytes = Buffer.from("verified object bytes");
const info = { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, mediaType: "application/octet-stream" };
const signal = () => new AbortController().signal;
const response = (value = bytes) => new Response(value);

test("实际读回并校验后交付，不覆盖已有目标", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  assert.deepEqual(await download(info, output, signal(), async () => response()), { path: output, sha256: info.sha256, size: info.size });
  assert.deepEqual(await readFile(output), bytes);
  let called = false;
  await assert.rejects(download(info, output, signal(), async () => { called = true; return response(); }), /目标已存在/);
  assert.equal(called, false);
  assert.deepEqual(await readdir(dir.path), ["copy"]);
});

test("路径非法、长度不符、同长度错内容和部分流错误不交付且清理", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  for (const path of ["relative", "//server/share/file", "\\\\server\\share\\file", dir.path, dir.path + "/", dir.path + "/.", dir.path + "/..", dir.path + "/x\0y"]) {
    await assert.rejects(download(info, path, signal(), async () => { throw Error("不应读取"); }), /绝对新文件路径|目标已存在/);
  }
  const cases = [
    () => new Response("denied secret", { status: 403 }),
    () => response(bytes.subarray(1)),
    () => response(Buffer.concat([bytes, Buffer.from("x")])),
    () => response(Buffer.alloc(bytes.length, 1)),
    () => {
      let first = true;
      return new Response(new ReadableStream({ pull(c) {
        if (first) { first = false; c.enqueue(bytes.subarray(0, 5)); }
        else c.error(Error("secret signed URL"));
      } }));
    },
  ];
  for (const make of cases) {
    await assert.rejects(download(info, join(dir.path, "copy"), signal(), async () => make()), (error: unknown) => {
      assert.ok(error instanceof Error && !error.message.includes("secret")); return true;
    });
    assert.deepEqual(await readdir(dir.path), []);
  }
});

test("下载期间竞争创建目标，保留竞争者内容", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  await assert.rejects(download(info, output, signal(), async () => {
    await writeFile(output, "other");
    return response();
  }), /目标已存在/);
  assert.equal(await readFile(output, "utf8"), "other");
  assert.deepEqual(await readdir(dir.path), ["copy"]);
});

test("中途取消释放流并清理，读取错误脱敏且存储错误保留", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  const output = join(dir.path, "copy");
  const controller = new AbortController();
  let cancelled = false;
  const pending = download(info, output, controller.signal, async () => new Response(new ReadableStream({
    start(c) { c.enqueue(bytes.subarray(0, 3)); },
    pull() { controller.abort("private reason"); },
    cancel() { cancelled = true; },
  })));
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled, true);
  for (const storage of [new StorageError("安全诊断"), new MissingObjectError()]) {
    await assert.rejects(download(info, output, signal(), async () => { throw storage; }), error => error === storage);
  }
  const PretendStorageError = class StorageError extends Error {};
  for (const error of [Error("secret signed URL"), new PretendStorageError("secret signed URL")]) {
    await assert.rejects(download(info, output, signal(), async () => { throw error; }), (result: unknown) => {
      assert.ok(result instanceof Error && !result.message.includes("secret") && result.cause === undefined); return true;
    });
  }
  assert.deepEqual(await readdir(dir.path), []);
});

test("清理失败时明确说明未交付并提示检查目录", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-fetch-"));
  try {
    await assert.rejects(download(info, join(dir.path, "copy"), signal(), async () => {
      await chmod(dir.path, 0o500);
      return response();
    }), /未交付.*清理失败/);
    const remaining = await readdir(dir.path);
    assert.equal(remaining.length, 1);
    assert.match(remaining[0]!, /^\.jr-fetch-/);
  } finally {
    await chmod(dir.path, 0o700);
  }
});
