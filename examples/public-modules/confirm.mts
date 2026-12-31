import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createObjectStore, identify, readLinks } from "@just-run/object-store-access";
import { pixel } from "./main.mjs";

// 单独运行的离线验证：只替换远端 HEAD 和出链签名器，索引由公开客户端建立和读取。
if (import.meta.main) {
  using work = mkdtempDisposableSync(join(tmpdir(), "image-index-"));
  const index = join(work.path, "objects.sqlite");
  const account = "0".repeat(32), bucket = "demo-images", prefix = "previews", scope = "demo";
  process.env = {
    OBJECT_STORE_ACCOUNT: account, OBJECT_STORE_BUCKET: bucket, OBJECT_STORE_PREFIX: prefix,
    OBJECT_STORE_SCOPE: scope, OBJECT_STORE_INDEX: index, OBJECT_STORE_DEFAULT_TTL: "2m",
  };
  const image = identify(pixel);
  writeFileSync(join(work.path, "pixel.png"), pixel);
  let heads = 0;
  globalThis.fetch = async (url, init) => {
    assert(init?.method === "HEAD" && new URL(String(url)).pathname.endsWith("/" + image.sha256));
    heads++;
    return new Response(null, { headers: { "content-type": image.mediaType, "content-length": String(image.size) } });
  };
  const client = createObjectStore({
    account, bucket, prefix, scope, index, root: work.path,
    accessKeyId: "offline", secretAccessKey: "offline", // 仅供上面的本地替身使用
  });
  const receipt = await client.prepare("pixel.png");
  assert.equal(receipt.confirmed, 1);

  const signal = new AbortController().signal;
  const open = () => ({ sign: (sha256: string, seconds?: number) => {
    assert(sha256 === image.sha256 && seconds === 120);
    return "https://example.invalid/preview";
  } });
  const links = await readLinks(receipt, signal, open);
  assert(links.length === 1 && links[0] === "https://example.invalid/preview");
  process.env.OBJECT_STORE_INDEX = join(work.path, "missing.sqlite");
  await assert.rejects(readLinks(receipt, signal, open), /resolve/);
  assert.equal(heads, 1);
  console.log(JSON.stringify({ confirmed: receipt.confirmed, links: links.length }));
}
