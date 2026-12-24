// 手动运行：node tests/integrations/object-store-large.integration.ts。只连接回环地址。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtempDisposable, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MiB = 1024 * 1024;

function diskBytes(path: string): number {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const name = join(path, entry.name);
    try { total += entry.isDirectory() ? diskBytes(name) : entry.isFile() ? statSync(name).size : 0; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return total;
}

async function generate(path: string, size: number, value: number) {
  const chunk = Buffer.alloc(MiB, value);
  const digest = createHash("sha256");
  await using file = await open(path, "wx");
  for (let offset = 0; offset < size; offset += chunk.length) {
    const part = chunk.subarray(0, Math.min(chunk.length, size - offset));
    await file.writeFile(part);
    digest.update(part);
  }
  return digest.digest("hex");
}

async function child(root: string, large: boolean) {
  const { environmentStore, localStore } = await import("../../plugins/object-store/local.ts");
  const { checkBatch } = await import("../../plugins/object-store/originals.ts");
  const source = join(root, "source"), scratch = join(root, "tmp");
  await mkdir(source);
  const sizes = large ? [96 * MiB, 80 * MiB] : [8 * MiB, 6 * MiB];
  const hashes = [await generate(join(source, "a"), sizes[0], 65), await generate(join(source, "b"), sizes[1], 66)];
  const expected = new Map(hashes.map((h, i) => [h, sizes[i]]));
  const uploaded = new Map<string, number>();
  const methods: string[] = [];
  let changed = false;
  let serverError: unknown;
  const server = createServer(async (req, res) => {
    try {
      const id = new URL(req.url!, "http://localhost").pathname.split("/").pop()!;
      methods.push(req.method!);
      assert.ok(expected.has(id));
      if (req.method === "HEAD") {
        // 整批核验完成后替换原路径；上传必须仍是旧快照。
        if (!changed) { changed = true; writeFileSync(join(source, "b"), "replaced"); }
        res.writeHead(404).end();
      } else if (req.method === "PUT") {
        assert.equal(req.headers["if-none-match"], "*");
        const digest = createHash("sha256");
        let size = 0;
        for await (const chunk of req) { digest.update(chunk); size += chunk.length; }
        assert.equal(digest.digest("hex"), id);
        assert.equal(size, expected.get(id));
        uploaded.set(id, (uploaded.get(id) ?? 0) + 1);
        res.writeHead(200, { date: new Date().toUTCString(), "x-amz-expiration": `expiry-date="${new Date(Date.now() + 86400000).toUTCString()}"` }).end();
      } else if (req.method === "GET") {
        assert.equal(id, hashes[1]);
        const block = Buffer.alloc(MiB, 66);
        res.writeHead(200, { "content-length": sizes[1] });
        for (let sent = 0; sent < sizes[1]; sent += MiB) {
          if (!res.write(block)) await once(res, "drain");
        }
        res.end();
      } else throw Error("unexpected method");
    } catch (error) { serverError = error; res.writeHead(500).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, `https://${"a".repeat(32)}.r2.cloudflarestorage.com`);
    url.protocol = "http:"; url.hostname = "127.0.0.1"; url.port = String(address.port);
    return nativeFetch(url, init);
  }) as typeof fetch;
  const base = process.memoryUsage();
  let rss = base.rss, external = base.external, disk = 0;
  const sample = () => {
    const m = process.memoryUsage();
    rss = Math.max(rss, m.rss);
    external = Math.max(external, m.external);
    disk = Math.max(disk, diskBytes(scratch));
  };
  const timer = setInterval(sample, 5);
  try {
    const env = { OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files", OBJECT_STORE_SCOPE: "one",
      OBJECT_STORE_INDEX: join(root, "index.sqlite"), OBJECT_STORE_ROOT: source,
      OBJECT_STORE_ACCESS_KEY_ID: "fixture", OBJECT_STORE_SECRET_ACCESS_KEY: "fixture",
      OBJECT_STORE_MAX_BYTES: String(128 * MiB), OBJECT_STORE_MAX_FILES: "64", OBJECT_STORE_MAX_BATCH_BYTES: String(192 * MiB) };
    // bindR2 的凭据来自受控的子进程环境。
    Object.assign(process.env, env);
    const binding = environmentStore(process.env);
    const manifest = { files: [{ path: "a" }, { path: "b" }, { path: "a" }] };
    const summary = { files: 3, distinct: 2, bytes: sizes[0] + sizes[1] };
    assert.deepEqual(await checkBatch(manifest, binding.files, undefined, binding.target.policy), summary);
    const receipt = await localStore(binding).prepare({ manifest });
    assert.partialDeepStrictEqual(receipt, summary);
    assert.deepEqual(receipt.objects.map(item => item.sha256), [hashes[0], hashes[1], hashes[0]]);
    assert.deepEqual([...uploaded.entries()].sort(), hashes.map(id => [id, 1]).sort());
    assert.equal(methods.filter(x => x === "PUT").length, 2);
    const resolved = await localStore(binding).prepare({ receipt });
    assert.deepEqual(resolved.objects, receipt.objects);
    const links = await localStore(binding).links({ receipt });
    assert.equal(links.length, 3);
    assert.ok(links[0] === links[2] && links[0] !== links[1]);
    const copy = join(root, "copy");
    await localStore(binding).fetch({ objects: [receipt.objects[1]] }, copy);
    assert.deepEqual(await checkBatch({ files: [{ path: "copy", sha256: hashes[1] }] },
      { OBJECT_STORE_ROOT: root }, undefined, binding.target.policy), { files: 1, distinct: 1, bytes: sizes[1] });
    assert.deepEqual(methods.sort(), ["GET", "HEAD", "HEAD", "PUT", "PUT"]);
    assert.ok(!serverError, String(serverError));
    sample();
  } finally {
    clearInterval(timer); globalThis.fetch = nativeFetch;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  assert.deepEqual(readdirSync(scratch), [], "临时快照必须清理");
  return { inputBytes: sizes[0] + sizes[1], peakRss: rss, peakExternal: external, peakTemp: disk, baseRss: base.rss, baseExternal: base.external };
}

if (process.argv[2] === "--child") {
  console.log(JSON.stringify(await child(process.argv[3], process.argv[4] === "large")));
} else {
  await using root = await mkdtempDisposable(join(tmpdir(), "jr-large-test-"));
  const reports = [];
  for (const size of ["small", "large"]) {
    const path = join(root.path, size);
    await mkdir(join(path, "tmp"), { recursive: true });
    // 独立进程使峰值可比；只继承必要环境，不携带真实凭据。
    const result = spawnSync(process.execPath, [import.meta.filename, "--child", path, size], {
      encoding: "utf8", timeout: 180000,
      env: { PATH: process.env.PATH, HOME: path, TMPDIR: join(path, "tmp"), TMP: join(path, "tmp"), TEMP: join(path, "tmp") },
    });
    assert.equal(result.status, 0, `${size}: ${result.stderr}\n${result.stdout}`);
    reports.push(JSON.parse(result.stdout.trim().split("\n").at(-1)!));
  }
  const [small, large] = reports;
  // 同并发比较，限制总量增长导致的额外驻留；临时盘上限含采样裕量。
  assert.ok(large.peakRss - small.peakRss < 128 * MiB, "RSS 增量超预算");
  assert.ok(large.peakExternal - small.peakExternal < 128 * MiB, "外部缓冲增量超预算");
  assert.ok(large.peakTemp <= 200 * MiB, "临时盘超预算");
  console.log(JSON.stringify({ small, large, budgets: { rssGrowth: 128 * MiB, externalGrowth: 128 * MiB, temp: 200 * MiB } }, null, 2));
}
