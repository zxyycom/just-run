import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkBatch } from "../../plugins/extensions/object-store/originals.ts";
import type { Limits } from "../../plugins/extensions/object-store/limits.ts";
import { references } from "../../plugins/extensions/object-store/references.ts";
import { environmentStore, localStore } from "../../plugins/extensions/object-store/local.ts";
import { destination } from "../../plugins/extensions/object-store/settings.ts";
import { binding } from "./object-store-fixture.ts";

const sha = (bytes: Buffer) => hash("sha256", bytes);

const policyError = (field: keyof Limits, value: number) => (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.ok(error.message.includes(field));
  assert.match(error.message, new RegExp(`\\b${value}\\b`));
  return true;
};

test("路径、附件与回执按生效限额分别检查边界和去重", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-limit-"));
  const env = { OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: dir.path };
  const target = destination(binding);
  async function example(path: string, text: string) {
    const bytes = Buffer.from(text);
    const sha256 = sha(bytes);
    const blob = { sha256, size: bytes.length };
    await writeFile(join(dir.path, path), bytes);
    await writeFile(join(dir.path, sha256), bytes);
    const ref = { ...blob, key: `files/${target.scope}/${sha256}`, mediaType: "application/octet-stream" };
    return { file: { path }, blob, ref };
  }
  const a = await example("a", "abcd");
  const b = await example("b", "efg");
  const batch = [a, b, a];
  const atLimit = { maxBytes: 4, maxFiles: 3, maxBatchBytes: 7 };
  const expected = { files: 3, distinct: 2, bytes: 7 };
  const objects = batch.map(item => item.ref);
  const receipt = (policy: Limits) => references({ objects }, { ...target, policy }).summary;
  assert.deepEqual(receipt(atLimit), expected);
  for (const kind of ["file", "blob"] as const) {
    const files = batch.map(item => item[kind]);
    assert.deepEqual(await checkBatch({ files }, env, undefined, atLimit), expected);
  }

  // 内容和顺序不变，每次只收紧一项，必须指出实际触发的配置和生效值。
  for (const field of ["maxBytes", "maxFiles", "maxBatchBytes"] as const) {
    const policy = { ...atLimit, [field]: atLimit[field] - 1 };
    const reason = policyError(field, policy[field]);
    assert.throws(() => receipt(policy), reason);
    for (const kind of ["file", "blob"] as const) {
      const files = batch.map(item => item[kind]);
      await assert.rejects(checkBatch({ files }, env, undefined, policy), reason);
    }
  }
});

test("环境限额贯穿路径、清单和回执，最后一项越限时无上游请求", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-limit-env-"));
  await writeFile(join(dir.path, "a"), "abcd");
  await writeFile(join(dir.path, "b"), "efg");
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; throw Error("unexpected network"); });
  // 提供隔离凭据，避免“零请求”只是因为签名前缺少凭据。
  const env = {
    ...binding, OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_INDEX: join(dir.path, "index.sqlite"),
    OBJECT_STORE_MAX_BYTES: "4", OBJECT_STORE_MAX_FILES: "3", OBJECT_STORE_MAX_BATCH_BYTES: "6",
    OBJECT_STORE_ACCESS_KEY_ID: "fixture", OBJECT_STORE_SECRET_ACCESS_KEY: "fixture",
  };
  t.mock.property(process, "env", env);
  const store = localStore(environmentStore(env));
  await assert.rejects(store.prepare({ paths: ["a", "b"] }), policyError("maxBatchBytes", 6));
  await assert.rejects(store.prepare({ manifest: { files: [{ path: "a" }, { path: "b" }] } }), policyError("maxBatchBytes", 6));
  assert.equal(requests, 0);
  const a = Buffer.from("abcd"), b = Buffer.from("efg");
  const target = destination(env);
  const objects = [a, b].map(bytes => ({
    key: `files/${target.scope}/${sha(bytes)}`, sha256: sha(bytes), size: bytes.length, mediaType: "application/octet-stream",
  }));
  await assert.rejects(store.prepare({ receipt: { objects } }), policyError("maxBatchBytes", 6));
  assert.equal(requests, 0);
});

test("默认单件 10 MiB、32 个位置及 64 MiB 去重总量，位置上限可提高", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-limit-default-"));
  await writeFile(join(dir.path, "x"), "x");
  const env = { OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: dir.path };
  const id = sha(Buffer.from("x"));
  await writeFile(join(dir.path, id), "x");
  const target = destination(binding);
  const raised = destination({ ...binding, OBJECT_STORE_MAX_FILES: "64" });
  const ref = { key: `files/${target.scope}/${id}`, sha256: id, size: 1, mediaType: "application/octet-stream" };
  for (const entry of [{ path: "x" }, { sha256: id, size: 1 }]) {
    assert.deepEqual(await checkBatch({ files: Array(32).fill(entry) }, env), { files: 32, distinct: 1, bytes: 1 });
    await assert.rejects(checkBatch({ files: Array(33).fill(entry) }, env), policyError("maxFiles", 32));
    assert.equal((await checkBatch({ files: Array(33).fill(entry) }, env, undefined, raised.policy)).files, 33);
  }
  assert.equal(references({ objects: Array(32).fill(ref) }, target).summary.files, 32);
  assert.throws(() => references({ objects: Array(33).fill(ref) }, target), policyError("maxFiles", 32));
  assert.equal(references({ objects: Array(33).fill(ref) }, raised).summary.files, 33);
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
