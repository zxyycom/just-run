import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMetrics, writeMetrics } from "@just-run/metrics";
import { destination, identify } from "@just-run/object-store-access";
import { createSettings } from "@just-run/settings";

// 一张 1 × 1 PNG。只确定目标，不连接存储或上传图片。
export const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64",
);

if (import.meta.main) {
  using work = mkdtempDisposableSync(join(tmpdir(), "image-demo-"));
  const settings = createSettings({ id: "image-demo", fields: { prefix: "inbox" } }, {
    cwd: work.path, home: work.path, env: {},
  });
  await settings.set("directory", "prefix", "previews");
  const { values, sources } = await settings.resolve("prefix");
  if (typeof values.prefix !== "string") throw Error("需要图片目录前缀");

  const image = identify(pixel);
  const { bucket, prefix } = destination({
    OBJECT_STORE_ACCOUNT: "0".repeat(32), OBJECT_STORE_BUCKET: "demo-images",
    OBJECT_STORE_PREFIX: values.prefix, OBJECT_STORE_SCOPE: "demo",
    OBJECT_STORE_INDEX: join(work.path, "objects.sqlite"),
  });

  const file = join(work.path, "metrics.sqlite");
  writeMetrics({ file, timeoutMs: 200 }, db => {
    db.exec("CREATE TABLE images (prefix TEXT, bytes INTEGER)");
    db.prepare("INSERT INTO images VALUES (?, ?)").run(prefix, image.size);
  });
  const rows = readMetrics(file, db => db.prepare("SELECT prefix, bytes FROM images").all());
  if (!rows.available) throw Error("找不到图片统计库");
  console.log(JSON.stringify({ image, bucket, prefix, source: sources.prefix, rows: rows.value }));
}
