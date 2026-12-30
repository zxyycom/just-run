import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { references } from "../../plugins/extensions/object-store/references.ts";
import { environmentStore, localStore } from "../../plugins/extensions/object-store/local.ts";
import { destination } from "../../plugins/extensions/object-store/settings.ts";
import { binding } from "./object-store-fixture.ts";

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
  await assert.rejects(store.prepare({ paths: ["a", "b"] }), /maxBatchBytes=6\b/);
  await assert.rejects(store.prepare({ manifest: { files: [{ path: "a" }, { path: "b" }] } }), /maxBatchBytes=6\b/);
  const { scope } = destination(env);
  const objects = ["abcd", "efg"].map(text => {
    const sha256 = hash("sha256", text);
    return { key: `files/${scope}/${sha256}`, sha256, size: text.length, mediaType: "application/octet-stream" };
  });
  await assert.rejects(store.prepare({ receipt: { objects } }), /maxBatchBytes=6\b/);
  assert.equal(requests, 0);
});

test("回执的默认上限：单件 10 MiB、32 个位置及去重后共 64 MiB", () => {
  const target = destination(binding);
  const make = (i: number, size: number) => {
    const sha256 = i.toString(16).padStart(64, "0");
    return { key: `files/${target.scope}/${sha256}`, sha256, size, mediaType: "application/octet-stream" };
  };
  const mib = 1024 * 1024;
  const full = Array.from({ length: 6 }, (_, i) => make(i, 10 * mib));
  const objects = [...full, make(6, 4 * mib), ...Array.from({ length: 25 }, () => full[0])];
  assert.deepEqual(references({ objects }, target).summary, { files: 32, distinct: 7, bytes: 64 * mib });
  assert.throws(() => references({ objects: [...objects, full[0]] }, target), /maxFiles=32\b/);
  assert.throws(() => references({ objects: [make(0, 10 * mib + 1)] }, target), /maxBytes=10485760\b/);
  assert.throws(() => references({ objects: [...full, make(6, 4 * mib + 1)] }, target), /maxBatchBytes=67108864\b/);
});
