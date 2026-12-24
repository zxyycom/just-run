import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkBatch } from "../../plugins/object-store/originals.ts";
import { references } from "../../plugins/object-store/references.ts";
import { environmentStore, localStore } from "../../plugins/object-store/local.ts";
import { destination } from "../../plugins/object-store/settings.ts";
import { binding } from "./object-store-fixture.ts";

const sha = (bytes: Buffer) => hash("sha256", bytes);
const limits = (maxBytes: number, maxFiles: number, maxBatchBytes: number) => ({ maxBytes, maxFiles, maxBatchBytes });
const policyError = (field: string, value: number) => (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.match(error.message, new RegExp(field));
  assert.match(error.message, new RegExp(`\\b${value}\\b`));
  return true;
};

test("路径、附件与回执按生效限额分别检查边界和去重", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-limit-"));
  const a = Buffer.from("abcd"), b = Buffer.from("efg"), extra = Buffer.from("abcde");
  for (const [name, bytes] of [["a", a], ["b", b], ["extra", extra], [sha(a), a], [sha(b), b], [sha(extra), extra]] as const) {
    await writeFile(join(dir.path, name), bytes);
  }
  const env = { OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: dir.path };
  const target = destination(binding);
  const item = (bytes: Buffer) => ({ key: `files/${target.scope}/${sha(bytes)}`, sha256: sha(bytes), size: bytes.length, mediaType: "application/octet-stream" });
  const source = (bytes: Buffer) => ({ sha256: sha(bytes), size: bytes.length });
  const groups = [
    [{ path: "a" }, { path: "b" }, { path: "a" }],
    [source(a), source(b), source(a)],
  ];
  const expected = { files: 3, distinct: 2, bytes: 7 };
  for (const files of groups) {
    assert.deepEqual(await checkBatch({ files }, env, undefined, limits(4, 3, 7)), expected);
    await assert.rejects(checkBatch({ files }, env, undefined, limits(3, 3, 7)), policyError("maxBytes", 3));
    await assert.rejects(checkBatch({ files }, env, undefined, limits(4, 2, 7)), policyError("maxFiles", 2));
    await assert.rejects(checkBatch({ files }, env, undefined, limits(4, 3, 6)), policyError("maxBatchBytes", 6));
  }
  const objects = [item(a), item(b), item(a)];
  assert.deepEqual(references({ objects }, target, limits(4, 3, 7)).summary, expected);
  for (const [policy, field, value] of [
    [limits(3, 3, 7), "maxBytes", 3],
    [limits(4, 2, 7), "maxFiles", 2],
    [limits(4, 3, 6), "maxBatchBytes", 6],
  ] as const) assert.throws(() => references({ objects }, target, policy), policyError(field, value));
  // 单件恰好达限及多一字节，不依赖其他阈值。
  for (const files of [[{ path: "extra" }], [source(extra)]]) {
    await assert.rejects(checkBatch({ files }, env, undefined, limits(4, 3, 10)), policyError("maxBytes", 4));
    assert.equal((await checkBatch({ files }, env, undefined, limits(5, 3, 10))).bytes, 5);
  }
  assert.throws(() => references({ objects: [item(extra)] }, target, limits(4, 3, 10)), policyError("maxBytes", 4));
  assert.equal(references({ objects: [item(extra)] }, target, limits(5, 3, 10)).summary.bytes, 5);
});

test("环境限额贯穿路径、清单和回执，最后一项越限时无上游请求", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-limit-env-"));
  await writeFile(join(dir.path, "a"), "abcd");
  await writeFile(join(dir.path, "b"), "efg");
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; throw Error("unexpected network"); });
  const env = { ...binding, OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_INDEX: join(dir.path, "index.sqlite"),
    OBJECT_STORE_MAX_BYTES: "4", OBJECT_STORE_MAX_FILES: "3", OBJECT_STORE_MAX_BATCH_BYTES: "6" };
  const store = localStore(environmentStore(env));
  await assert.rejects(store.prepare({ paths: ["a", "b"] }), policyError("maxBatchBytes", 6));
  await assert.rejects(store.prepare({ manifest: { files: [{ path: "a" }, { path: "b" }] } }), policyError("maxBatchBytes", 6));
  assert.equal(requests, 0);
  const a = Buffer.from("abcd"), b = Buffer.from("efg");
  const target = destination(env);
  const objects = [a, b].map(bytes => ({ key: `files/${target.scope}/${sha(bytes)}`, sha256: sha(bytes), size: bytes.length, mediaType: "application/octet-stream" }));
  await assert.rejects(store.prepare({ receipt: { objects } }), policyError("maxBatchBytes", 6));
  assert.equal(requests, 0);
});

test("默认 32 个位置及 64 MiB 去重总量，调整后可收紧或提高", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-limit-default-"));
  await writeFile(join(dir.path, "x"), "x");
  const env = { OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: dir.path };
  const id = sha(Buffer.from("x"));
  await writeFile(join(dir.path, id), "x");
  const target = destination(binding);
  const ref = { key: `files/${target.scope}/${id}`, sha256: id, size: 1, mediaType: "application/octet-stream" };
  for (const entry of [{ path: "x" }, { sha256: id, size: 1 }]) {
    assert.deepEqual(await checkBatch({ files: Array(32).fill(entry) }, env), { files: 32, distinct: 1, bytes: 1 });
    await assert.rejects(checkBatch({ files: Array(33).fill(entry) }, env), policyError("maxFiles", 32));
    assert.equal((await checkBatch({ files: Array(33).fill(entry) }, env, undefined, limits(10 * 1024 * 1024, 64, 64 * 1024 * 1024))).files, 33);
  }
  assert.equal(references({ objects: Array(32).fill(ref) }, target).summary.files, 32);
  assert.throws(() => references({ objects: Array(33).fill(ref) }, target), policyError("maxFiles", 32));
  assert.equal(references({ objects: Array(33).fill(ref) }, target, limits(10 * 1024 * 1024, 64, 64 * 1024 * 1024)).summary.files, 33);
  const make = (i: number, size: number) => {
    const sha256 = i.toString(16).padStart(64, "0");
    return { key: `files/${target.scope}/${sha256}`, sha256, size, mediaType: "application/octet-stream" };
  };
  const mib = 1024 * 1024;
  const maxSingle = make(1, 10 * mib);
  assert.equal(references({ objects: [maxSingle] }, target).summary.bytes, 10 * mib);
  assert.throws(() => references({ objects: [{ ...maxSingle, size: 10 * mib + 1 }] }, target), policyError("maxBytes", 10 * mib));
  const total = [...Array.from({ length: 6 }, (_, i) => make(i + 1, 10 * mib)), make(7, 4 * mib)];
  assert.equal(references({ objects: total }, target).summary.bytes, 64 * mib);
  assert.throws(() => references({ objects: [...total.slice(0, 6), make(7, 4 * mib + 1)] }, target), policyError("maxBatchBytes", 64 * mib));
});
