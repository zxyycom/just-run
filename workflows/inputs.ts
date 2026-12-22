// 在 Just Run 仓根目录手动运行：node workflows/inputs.ts
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { createBlobs } from "../src/blobs.ts";
import { prepareInputs } from "../src/inputs.ts";

const base = await mkdtemp(join(tmpdir(), "just-run-inputs-"));
try {
  const bytes = Buffer.concat([Buffer.alloc(160_000, 52), Buffer.from("end")]);
  const sha256 = hash("sha256", bytes);
  const ref = { sha256, size: bytes.length };
  const root = join(base, "blobs");
  const blobs = createBlobs(root);
  const slots = { render: ["/media/*/from"], inner: ["/asset"], plain: [] };
  const file = (name: string) => ({ run: { $render: { media: [{ from: { $file: name } }] } } });
  const resolved = { run: { $render: { media: [{ from: ref }] } } };
  await writeFile(join(base, "a"), bytes);
  await writeFile(join(base, "b"), bytes);

  // 独立请求都先看到缺件，再同时开始传入。
  const paths = ["a", "b"];
  const ready = Promise.withResolvers<void>();
  let arrivals = 0;
  const rows = await Promise.all(paths.map(name =>
    prepareInputs(file(name), slots, async (id, path) => {
      assert.equal(await blobs.has(id), false);
      if (++arrivals === paths.length) ready.resolve();
      await ready.promise;
      assert.deepEqual(await blobs.put(id, createReadStream(path)), ref);
    }, base)));
  for (const row of rows) assert.deepEqual(row, resolved);
  assert.deepEqual(await readdir(root), [sha256]);
  assert.deepEqual(await buffer(await blobs.get(sha256)), bytes);
  console.log("两条独立请求，异名同内容，1 份完整文件", ref);

  const restored = createBlobs(root);
  // 引用的是已准备的内容，不是需要再次解析的本地路径。
  const reused = await prepareInputs({
    defs: { source: ref },
    run: { $render: { media: [{ from: { $ref: "#/defs/source" } }] } },
    variants: { preview: {}, full: {} },
  }, slots, async () => assert.fail("传内容引用不能重新补件"), base);
  assert.deepEqual(reused, { tasks: ["preview", "full"].map(id => ({ id, ...resolved })) });
  let transfers = 0;
  async function supply(id: string, path: string) {
    if (await restored.has(id)) return;
    transfers++;
    await restored.put(id, createReadStream(path));
  }
  const missing = { $file: "never-read" };
  const request = {
    defs: { source: { $eagle: "E1" }, unused: missing },
    schedule: { limits: { cpu: 3 } },
    run: { $render: { media: [{ from: { $ref: "#/defs/source" } }], data: missing } },
    variants: { first: {}, second: { media: [{ from: { $inner: { asset: { $library: "L1" } } } }] } },
  };
  const lookups: string[] = [];
  const sources = {
    eagle: (id: string) => { lookups.push(id); return "a"; },
    library: async (id: string) => { lookups.push(id); return "b"; },
  };
  await assert.rejects(prepareInputs({ ...request, schedule: { priority: 0 } }, slots, supply, base, sources),
    /\/schedule\/priority/);
  assert.equal(lookups.length, 0, "旧调度字段必须在读取内容前拒绝");
  await assert.rejects(prepareInputs(request, slots, supply, base, { eagle: sources.eagle }), /library.*未授权/);
  assert.equal(lookups.length, 0, "后项缺授权时前项也不能读");
  const result = await prepareInputs(request, slots, supply, base, sources);
  assert.deepEqual(lookups, ["E1", "L1"]);
  assert.deepEqual(result, {
    schedule: { limits: { cpu: 3 } },
    tasks: [
      { id: "first", run: { $render: { media: [{ from: ref }], data: missing } } },
      { id: "second", run: { $render: { media: [{ from: { $inner: { asset: ref } } }], data: missing } } },
    ],
  });
  const plain = { id: "raw", run: { $plain: { priority: 0, media: [{ from: missing }] } } };
  const nestedPlain = { run: { $render: { media: [{ from: { $plain: { from: missing } } }] } } };
  assert.deepEqual(await prepareInputs(nestedPlain, {
    render: ["/media/*/from/$plain/from", "/media/*/from"], plain: [],
  }, supply, base), nestedPlain, "父实例不能跨过子实例的槽位白名单");
  assert.deepEqual(await prepareInputs({ tasks: [structuredClone(plain), { id: "ok", ...file("a") }] }, slots, supply, base),
    { tasks: [plain, { id: "ok", ...resolved }] });
  assert.equal(transfers, 0, "重开后有效文件不重传");
  console.log("变体、引用、嵌套、不同实例透传、整批授权和重用通过");

  const path = join(root, sha256);
  for (const damage of ["缺件", "同大小损坏"]) {
    if (damage === "缺件") await unlink(path);
    else await writeFile(path, Buffer.alloc(bytes.length));
    assert.equal(await restored.has(sha256), false);
    await assert.rejects(restored.get(sha256), /缺失或损坏/);
    assert.deepEqual(await prepareInputs(file("a"), slots, supply, base), resolved);
    assert.deepEqual(await buffer(await restored.get(sha256)), bytes);
  }
  assert.equal(transfers, 2);
  // 旧内容已在目标存储。第二次解析返回同一路径，但内容已等长替换。
  const changed = Buffer.alloc(bytes.length, 53);
  const next = { sha256: hash("sha256", changed), size: changed.length };
  const swapped = await prepareInputs({ tasks: [
    { id: "before", ...file("a") }, { id: "after", run: { $inner: { asset: { $library: "replacement" } } } },
  ] }, slots, supply, base, { library: async () => { await writeFile(join(base, "a"), changed); return "a"; } });
  assert.deepEqual(swapped, { tasks: [
    { id: "before", ...resolved }, { id: "after", run: { $inner: { asset: next } } },
  ] });
  assert.equal(transfers, 3, "同名换内容必须重新补件");
  console.log("缺件、同大小损坏和同名换内容各补 1 次");

  const destination = join(base, "downloads");
  const downloads = createBlobs(destination);
  async function* interrupted() {
    yield bytes.subarray(0, 3);
    assert(!(await readdir(destination)).includes(sha256), "首块写入后不能提前发布成品");
    throw new Error("下载断开");
  }
  await assert.rejects(downloads.put(sha256, interrupted()), /下载断开/);
  await assert.rejects(downloads.put(sha256, Readable.from([bytes.subarray(1)])), /摘要不符/);
  assert.deepEqual(await readdir(destination), [], "失败不能发布成品或遗留半件");
  await downloads.put(sha256.toUpperCase(), await restored.get(sha256));
  await assert.rejects(downloads.put(sha256, Readable.from([Buffer.from("bad")])), /摘要不符/);
  assert.deepEqual(await buffer(await downloads.get(sha256)), bytes);
  await assert.rejects(downloads.has("../" + sha256), /64 位/);
  console.log("下载中断、截断、重取和已有文件保护通过");
} finally {
  await rm(base, { recursive: true, force: true });
}
