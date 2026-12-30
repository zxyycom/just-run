import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { cp, mkdir, mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { promisify } from "node:util";
import { callAction } from "@just-run/actions";
import { createBlobs } from "../../plugins/service/state/blobs.ts";
import { object, type Json } from "../../plugins/contracts/model.ts";
import { executeAction } from "../../plugins/execution/index.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { objectKey, openIndex } from "../../plugins/extensions/object-store/confirm.ts";
import { checkBatch } from "../../plugins/extensions/object-store/originals.ts";
import pkg from "../../plugins/extensions/object-store/package.json" with { type: "json" };
import { destination } from "../../plugins/extensions/object-store/settings.ts";
import { binding, expires, isolated, jpeg, launcher, offline, plugin } from "./object-store-fixture.ts";

test("只复制包清单列出的文件，不安装 CLI 或上传依赖也能从公开动作核验原件", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-check-"));
  const store = join(dir.path, "store");
  for (const file of ["package.json", ...pkg.files]) await cp(join(plugin, file), join(store, file));
  const blobs = join(dir.path, "blobs");
  const ref = { sha256: hash("sha256", "four"), size: 4 };
  await mkdir(blobs);
  await writeFile(join(blobs, ref.sha256), "four");
  t.mock.property(process, "env", {
    ...isolated(dir.path), OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: blobs,
    OBJECT_STORE_MAX_BATCH_BYTES: "4", OBJECT_STORE_DEFAULT_TTL: "invalid",
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected network"); });
  const verify = () => callAction(join(store, "jr.yaml"), "check", { files: [{ path: "sample.txt" }, ref] });
  const sample = join(dir.path, "sample.txt");
  await writeFile(sample, "x");
  await assert.rejects(verify(), /maxBatchBytes=4/);
  await writeFile(sample, "four");
  assert.deepEqual(await verify(), { files: 2, distinct: 1, bytes: 4 });
  assert.equal(fetch.mock.callCount(), 0);
});

test("check 和 prepare 按清单取整批或单项槽，已知件数超限时不启动取值动作", async t => {
  t.mock.property(process, "env", { ...binding, OBJECT_STORE_MAX_FILES: "1", OBJECT_STORE_MAX_BYTES: "1" });
  const item = { sha256: hash("sha256", "a"), size: 1 };
  const oversized = { sha256: hash("sha256", "ab"), size: 2 };
  for (const action of ["check", "prepare"]) {
    const { registry } = await loadActions(join(plugin, "jr.yaml"), { target: action });
    const source = t.mock.fn((value: Json) => value);
    registry.set("source", { version: "local", readOnly: true, plugin: { default: source } });
    const run = (files: Json) => executeAction({ registry }, action, { files });
    await assert.rejects(run([{ $source: item }, { $source: item }]), /maxFiles=1/);
    assert.equal(source.mock.callCount(), 0);
    await assert.rejects(run({ $source: [item, item] }), /maxFiles=1/);
    assert.equal(source.mock.callCount(), 1);
    await assert.rejects(run([{ $source: oversized }]), /maxBytes=1/);
    assert.equal(source.mock.callCount(), 2);
  }
});

test("JR 动作按执行端限额准备路径和附件，移走原件后按回执复查", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-flow-"));
  const blobs = join(dir.path, "blobs");
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 1, 43);
  const ref = await createBlobs(blobs).put(hash("sha256", bytes), Readable.from([bytes]));
  const source = join(dir.path, "a.bin");
  await writeFile(source, jpeg);
  const env = {
    ...isolated(dir.path), ...binding, JR_INVOKED_AS: "global-jr",
    OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: blobs, OBJECT_STORE_INDEX: join(dir.path, "hits.sqlite"),
    OBJECT_STORE_MAX_FILES: "33", OBJECT_STORE_MAX_BYTES: String(bytes.length),
  };
  // 用户设置损坏不应影响只读执行环境的托管动作。
  const settings = join(dir.path, ".config/jr/settings/@just-run/object-store");
  await mkdir(settings, { recursive: true });
  await writeFile(join(settings, "settings.yaml"), "[");
  async function run(action: "prepare" | "resolve", input: unknown): Promise<unknown> {
    const task = promisify(execFile)(process.execPath, [offline, launcher, "run", "-"], {
      cwd: plugin, env, windowsHide: true, signal: t.signal, timeout: 30_000,
    });
    task.child.stdin!.end(JSON.stringify({ run: { ["$" + action]: input } }));
    const output: unknown = JSON.parse((await task).stdout);
    assert(Array.isArray(output) && output.length === 1 && object(output[0]));
    return output[0].result;
  }
  // 只预置两项本地确认，不借准备动作本身生成预期回执。
  const { file, scope } = destination(env);
  const photo = { sha256: hash("sha256", jpeg), size: jpeg.length, mediaType: "image/jpeg" };
  const blob = { ...ref, mediaType: "application/octet-stream" };
  const index = openIndex(file, scope);
  try {
    for (const item of [photo, blob]) await index.ensure(objectKey(item), async () => expires());
  } finally {
    index.close();
  }
  const files = [ref, { path: "a.bin" }, ...Array.from({ length: 31 }, () => ref)];
  const receipt = await run("prepare", { files });
  const objects = Array.from({ length: 33 }, (_, i) => {
    const item = i === 1 ? photo : blob;
    return { ...item, key: `files/${scope}/${item.sha256}` };
  });
  assert.deepEqual(receipt, {
    files: 33, distinct: 2, bytes: bytes.length + jpeg.length, localHits: 2, confirmed: 0,
    keys: objects.map(item => item.key), objects,
  });
  await unlink(source);
  await unlink(join(blobs, ref.sha256));
  assert.deepEqual(await run("resolve", receipt), receipt);
});

test("内容目录以摘要定位，仍逐项核对实际字节和声称的长度", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-blob-"));
  const sha256 = hash("sha256", jpeg);
  const file = join(dir.path, sha256);
  const ref = { sha256, size: jpeg.length };
  const check = (files: unknown[]) => checkBatch({ files }, { OBJECT_STORE_BLOBS: dir.path });
  await writeFile(file, jpeg);
  await assert.rejects(check([ref, { ...ref, size: ref.size + 1 }]), /第 2 .*size/);
  await assert.rejects(check([{ ...ref, path: "a" }]), /第 1 .*path/);
  await writeFile(file, Buffer.alloc(ref.size));
  await assert.rejects(check([ref]), /第 1 .*SHA-256/);
});

test("目标校验和原件根目录内的相对路径", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-root-"));
  assert.throws(() => destination({ ...binding, OBJECT_STORE_ACCOUNT: "bad" }), /ACCOUNT/);
  assert.throws(() => destination({ ...binding, OBJECT_STORE_INDEX: "relative.sqlite" }), /INDEX/);
  if (process.platform === "win32") assert.throws(() => destination({ ...binding, OBJECT_STORE_INDEX: "/db" }), /INDEX/);
  for (const path of [dir.path, "../outside", "C:outside"]) {
    await assert.rejects(checkBatch({ files: [{ path }] }, { OBJECT_STORE_ROOT: dir.path }), /相对文件路径/);
  }
});
