// 手动运行：node tests/integrations/object-store-large.integration.ts。只连接回环地址。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, createWriteStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtempDisposable, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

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
  const { environmentStore, localStore } = await import("../../plugins/extensions/object-store/local.ts");
  const { checkBatch } = await import("../../plugins/extensions/object-store/originals.ts");
  const source = join(root, "source"), scratch = join(root, "tmp");
  await mkdir(source);
  const sizes = large ? [96 * MiB, 80 * MiB] : [8 * MiB, 6 * MiB];
  const hashes = [await generate(join(source, "a"), sizes[0], 65), await generate(join(source, "b"), sizes[1], 66)];
  const expected = new Map(hashes.map((h, i) => [h, sizes[i]]));
  const saved = join(root, "uploaded-b");
  const uploaded = new Map<string, number>();
  const methods: string[] = [];
  const serverErrors: unknown[] = [];
  const requests: Promise<void>[] = [];
  const env = { OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files", OBJECT_STORE_SCOPE: "one",
    OBJECT_STORE_INDEX: join(root, "index.sqlite"), OBJECT_STORE_ROOT: source,
    OBJECT_STORE_ACCESS_KEY_ID: "fixture", OBJECT_STORE_SECRET_ACCESS_KEY: "fixture",
    OBJECT_STORE_MAX_BYTES: String(128 * MiB), OBJECT_STORE_MAX_FILES: "64", OBJECT_STORE_MAX_BATCH_BYTES: String(192 * MiB) };
  // bindR2 的凭据来自受控的子进程环境。
  Object.assign(process.env, env);
  const binding = environmentStore(process.env);
  const pathname = (id: string) => `/fixture/files/${binding.target.scope}/${id}`;
  const base = process.memoryUsage();
  let rss = base.rss, external = base.external, disk = 0;
  const sampleDisk = () => { disk = Math.max(disk, diskBytes(scratch)); };
  const sample = () => {
    const m = process.memoryUsage();
    rss = Math.max(rss, m.rss);
    external = Math.max(external, m.external);
    sampleDisk();
  };
  let changed = false;
  async function serve(req: IncomingMessage, res: ServerResponse) {
    assert.ok(req.method && req.url);
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    const id = path.slice(path.lastIndexOf("/") + 1);
    const expectedSize = expected.get(id);
    assert.ok(expectedSize && path === pathname(id), "请求应指向本次测试的对象键");
    methods.push(req.method);
    if (req.method === "HEAD") {
      // 整批核验完成、尚未上传；即使定时采样未命中，也计入此时全部快照。
      if (!changed) {
        sampleDisk();
        changed = true;
        writeFileSync(join(source, "b"), "replaced");
      }
      res.writeHead(404).end();
    } else if (req.method === "PUT") {
      assert.equal(req.headers["if-none-match"], "*");
      const digest = createHash("sha256");
      let size = 0;
      async function* checkedBody() {
        for await (const chunk of req) {
          digest.update(chunk);
          size += chunk.length;
          yield chunk;
        }
      }
      if (id === hashes[1]) {
        // 只保留将被取回的 B，用实际收到的 PUT 字节服务 GET。
        await pipeline(checkedBody(), createWriteStream(saved, { flags: "wx" }));
      } else {
        for await (const _chunk of checkedBody()) { /* 其余对象只核对内容，不另占磁盘。 */ }
      }
      assert.equal(digest.digest("hex"), id);
      assert.equal(size, expectedSize);
      uploaded.set(id, (uploaded.get(id) ?? 0) + 1);
      res.writeHead(200, { date: new Date().toUTCString(), "x-amz-expiration": `expiry-date="${new Date(Date.now() + 86400000).toUTCString()}"` }).end();
    } else if (req.method === "GET") {
      assert.equal(id, hashes[1]);
      assert.equal(uploaded.get(id), 1);
      res.writeHead(200, { "content-length": expectedSize });
      await pipeline(createReadStream(saved), res);
    } else throw Error("unexpected method");
  }
  const server = createServer((req, res) => {
    requests.push(serve(req, res).catch(error => {
      serverErrors.push(error);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.origin, `https://${"a".repeat(32)}.r2.cloudflarestorage.com`);
    url.protocol = "http:"; url.hostname = "127.0.0.1"; url.port = String(address.port);
    return nativeFetch(url, { ...init, redirect: "error" });
  };
  const timer = setInterval(sample, 5);
  try {
    const manifest = { files: [{ path: "a" }, { path: "b" }, { path: "a" }] };
    const summary = { files: 3, distinct: 2, bytes: sizes[0] + sizes[1] };
    assert.deepEqual(await checkBatch(manifest, binding.files, undefined, binding.target.policy), summary);
    const receipt = await localStore(binding).prepare({ manifest });
    assert.partialDeepStrictEqual(receipt, summary);
    assert.deepEqual(receipt.objects.map(item => item.sha256), [hashes[0], hashes[1], hashes[0]]);
    assert.deepEqual([...uploaded.entries()].sort(), hashes.map(id => [id, 1]).sort());
    assert.deepEqual(readdirSync(scratch), [], "准备完成后不得继续持有上传快照");
    const resolved = await localStore(binding).prepare({ receipt });
    assert.deepEqual(resolved.objects, receipt.objects);
    const links = await localStore(binding).links({ receipt });
    assert.deepEqual(links.map(link => {
      const url = new URL(link);
      assert.equal(url.origin, binding.target.endpoint);
      assert.ok(url.searchParams.has("X-Amz-Signature"));
      return url.pathname;
    }), [pathname(hashes[0]), pathname(hashes[1]), pathname(hashes[0])]);
    assert.ok(links[0] === links[2], "同内容的两个位置共享链接");
    const output = join(root, "download");
    await mkdir(output);
    const copy = join(output, "copy");
    await localStore(binding).fetch({ objects: [receipt.objects[1]] }, copy);
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(copy)) digest.update(chunk);
    assert.equal(digest.digest("hex"), hashes[1]);
    assert.equal(statSync(copy).size, sizes[1]);
    assert.deepEqual(readdirSync(output), ["copy"], "取回目录只应保留交付件");
    assert.deepEqual(methods.sort(), ["GET", "HEAD", "HEAD", "PUT", "PUT"]);
    sample();
  } finally {
    clearInterval(timer); globalThis.fetch = nativeFetch;
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
    await Promise.all(requests);
    if (serverErrors.length) throw new AggregateError(serverErrors, "回环存储请求失败");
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
    if (result.error) throw Error(`${size}: 无法完成回环子进程`, { cause: result.error });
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
