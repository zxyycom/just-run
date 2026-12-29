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
import { prepareObjects } from "../../plugins/extensions/object-store/objects.ts";
import pkg from "../../plugins/extensions/object-store/package.json" with { type: "json" };
import { destination } from "../../plugins/extensions/object-store/settings.ts";
import { localBatch, localPaths } from "../../plugins/extensions/object-store/snapshots.ts";
import { binding, expires, isolated, jpeg, launcher, offline, plugin } from "./object-store-fixture.ts";

test("只复制包清单列出的文件，不安装 CLI 或上传依赖也能从公开动作核验原件", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-check-"));
  const store = join(dir.path, "store");
  for (const file of ["package.json", ...pkg.files]) await cp(join(plugin, file), join(store, file));
  t.mock.property(process, "env", {
    ...isolated(dir.path), OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_MAX_BATCH_BYTES: "4", OBJECT_STORE_DEFAULT_TTL: "invalid",
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected network"); });
  const verify = () => callAction(join(store, "jr.yaml"), "check", { files: [{ path: "sample.txt" }] });
  const sample = join(dir.path, "sample.txt");
  await writeFile(sample, "hello");
  await assert.rejects(verify(), /maxBatchBytes=4/);
  await writeFile(sample, "four");
  assert.deepEqual(await verify(), { files: 1, distinct: 1, bytes: 4 });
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

test("JR 动作接受路径和托管内容引用；移走内容后按对象回执复查", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-flow-"));
  const blobs = join(dir.path, "blobs");
  const env = {
    ...isolated(dir.path), ...binding, JR_INVOKED_AS: "global-jr",
    OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: blobs, OBJECT_STORE_INDEX: join(dir.path, "hits.sqlite"),
  };
  // 用户设置损坏不应影响只读执行环境的托管动作。
  const settings = join(dir.path, ".config/jr/settings/@just-run/object-store");
  await mkdir(settings, { recursive: true });
  await writeFile(join(settings, "settings.yaml"), "[");
  async function run(action: "check" | "prepare" | "resolve", input: unknown): Promise<unknown> {
    const task = promisify(execFile)(process.execPath, [offline, launcher, "run", "-"], {
      cwd: plugin, env, windowsHide: true, signal: t.signal, timeout: 30_000,
    });
    task.child.stdin!.end(JSON.stringify({ run: { ["$" + action]: input } }));
    const output: unknown = JSON.parse((await task).stdout);
    assert(Array.isArray(output) && output.length === 1 && object(output[0]));
    return output[0].result;
  }
  const bytes = Buffer.from("hello");
  const digest = hash("sha256", bytes);
  const ref = await createBlobs(blobs).put(digest, Readable.from([bytes]));
  const source = join(dir.path, "example.txt");
  await writeFile(source, bytes);
  const input = { files: [{ path: "example.txt" }, ref] };
  const stats = { files: 2, distinct: 1, bytes: bytes.length };
  assert.deepEqual(await run("check", input), stats);
  // 以隔离索引模拟已确认的同域对象，执行端没有任何存储凭据。
  const target = destination(env);
  await using originals = await localPaths([digest], blobs);
  await prepareObjects(originals, { confirm: async () => expires() }, t.signal, target);
  const receipt = await run("prepare", input);
  const key = "files/" + target.scope + "/" + digest;
  const item = { key, sha256: digest, size: bytes.length, mediaType: "application/octet-stream" };
  assert.deepEqual(receipt, { ...stats, localHits: 1, confirmed: 0, keys: [key, key], objects: [item, item] });
  await unlink(source);
  await unlink(join(blobs, digest));
  assert.deepEqual(await run("resolve", receipt), receipt);
  // 形状检查不能用旧默认值拒绝执行端已经放行的批次或回执。
  const large = Buffer.alloc(10 * 1024 * 1024 + 1, 43);
  const content = await createBlobs(blobs).put(hash("sha256", large), Readable.from([large]));
  const repeated = { files: Array(33).fill(content) };
  await assert.rejects(run("check", repeated), /maxFiles=32/);
  Object.assign(env, { OBJECT_STORE_MAX_FILES: "64", OBJECT_STORE_MAX_BYTES: String(large.length) });
  assert.deepEqual(await run("check", repeated), { files: 33, distinct: 1, bytes: large.length });
  const { policy } = destination(env);
  await using batch = await localPaths([content.sha256], blobs, t.signal, policy);
  await prepareObjects(batch, { confirm: async () => expires() }, t.signal, target);
  const result = await run("prepare", repeated);
  assert.ok(object(result) && Array.isArray(result.objects));
  assert.equal(result.objects.length, 33);
  assert.deepEqual(await run("resolve", result), result);
  Object.assign(env, { OBJECT_STORE_MAX_BYTES: String(large.length - 1) });
  await assert.rejects(run("resolve", result), /maxBytes=10485760/);
});

test("内容目录以摘要定位，仍逐项核对实际字节和声称的长度", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-blob-"));
  const sha256 = hash("sha256", jpeg);
  const file = join(dir.path, sha256);
  const ref = { sha256, size: jpeg.length };
  const check = (files: unknown[]) => localBatch({ files }, { OBJECT_STORE_BLOBS: dir.path });
  await writeFile(file, jpeg);
  await assert.rejects(check([ref, { ...ref, size: ref.size + 1 }]), /第 2 .*size/);
  await assert.rejects(check([{ ...ref, path: "a" }]), /第 1 .*path/);
  await writeFile(file, Buffer.alloc(ref.size));
  await assert.rejects(check([ref]), /第 1 .*SHA-256/);
});

test("目标校验和原件根目录内的相对路径", async () => {
  assert.throws(() => destination({ ...binding, OBJECT_STORE_ACCOUNT: "bad" }), /ACCOUNT/);
  if (process.platform === "win32") assert.throws(() => destination({ ...binding, OBJECT_STORE_INDEX: "/db" }), /INDEX/);
  for (const path of [import.meta.filename, "../outside", "C:outside", ".", "a\0b"]) {
    await assert.rejects(localPaths([path], import.meta.dirname), /相对文件路径/);
  }
});
