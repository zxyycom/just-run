import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempDisposable, readdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { createBlobs } from "../../plugins/service/state/blobs.ts";
import { prepareInputs } from "../../plugins/inputs/inputs.ts";

const bytes = Buffer.concat([Buffer.alloc(160_000, 52), Buffer.from("end")]);
const sha256 = hash("sha256", bytes);
const ref = { sha256, size: bytes.length };

test("同摘要在途写入仍要核对跟随者的内容，坏流不能冒领成功", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-blobs-"));
  const blobs = createBlobs(lab.path);
  const [first, valid, invalid] = await Promise.allSettled([
    blobs.put(sha256, Readable.from([bytes])),
    blobs.put(sha256, Readable.from([bytes])),
    blobs.put(sha256, Readable.from([bytes.subarray(1)])),
  ]);
  assert.deepEqual(first, { status: "fulfilled", value: ref });
  assert.deepEqual(valid, first);
  assert.equal(invalid.status, "rejected");
  assert.match(String(invalid.reason), /摘要不符/);
  assert.deepEqual(await readdir(lab.path), [sha256]);
  assert.deepEqual(await buffer(await blobs.get(sha256)), bytes);
});

test("先核对整批调度和授权，再按子槽位解析；异名同内容只补一次", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const base = lab.path;
  await writeFile(join(base, "a"), bytes);
  await writeFile(join(base, "b"), bytes);
  const slots = { render: ["/media/*/from"], inner: ["/asset"] };
  const sent: string[] = [];
  async function supply(id: string) { sent.push(id); }
  const missing = { $file: "never-read" };
  const request = {
    defs: { source: { $eagle: "E1" }, unused: missing },
    schedule: { limits: { cpu: 3 } },
    run: { $render: { media: [{ from: { $ref: "#/defs/source" } }], data: missing } },
    variants: { first: {}, second: { media: [{ from: { $inner: { asset: { $library: "L1" } } } }] } },
  };
  const lookups: string[] = [];
  const sources = {
    eagle: (id: string) => { lookups.push("eagle:" + id); return "a"; },
    library: async (id: string) => { lookups.push("library:" + id); return "b"; },
  };
  const relations = { first: { observes: ["second"] }, second: { dependsOn: ["first"] } };
  await assert.rejects(prepareInputs({ ...request, schedule: { relations } }, slots, supply, base, sources),
    /\/schedule\/relations.*循环/);
  assert.equal(lookups.length, 0, "关系成环时不得读原件");
  assert.deepEqual(sent, []);
  await assert.rejects(prepareInputs(request, slots, supply, base, { eagle: sources.eagle }), /library.*未授权/);
  assert.equal(lookups.length, 0, "后项缺授权时前项也不能读");
  assert.deepEqual(sent, [], "后项缺授权时不能先补件");
  const result = await prepareInputs(request, slots, supply, base, sources);
  assert.deepEqual(lookups.sort(), ["eagle:E1", "library:L1"]);
  assert.deepEqual(sent, [sha256]);
  assert.deepEqual(result, {
    schedule: { limits: { cpu: 3 } },
    tasks: [
      { id: "first", run: { $render: { media: [{ from: ref }], data: missing } } },
      { id: "second", run: { $render: { media: [{ from: { $inner: { asset: ref } } }], data: missing } } },
    ],
  });
});

test("父槽位不能越过子调用读取文件，已准备的内容引用不再补传", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const slots = { render: ["/media/*/from/$plain/from", "/media/*/from"], plain: [] };
  const child = { $plain: { from: { $file: "never-read" } } };
  const request = { run: { $render: { media: [{ from: child }, { from: ref }] } } };
  let uploads = 0;
  const result = await prepareInputs(structuredClone(request), slots, async () => { uploads++; }, lab.path);
  assert.equal(uploads, 0);
  assert.deepEqual(result, request);
});

test("等长损坏不能靠文件名和长度蒙混过关，按原摘要补件后可读", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-blobs-"));
  await writeFile(join(lab.path, sha256), Buffer.alloc(bytes.length));
  const blobs = createBlobs(lab.path);
  assert.equal(await blobs.has(sha256), false);
  await assert.rejects(blobs.get(sha256), /缺失或损坏/);
  await blobs.put(sha256, Readable.from([bytes]));
  assert.deepEqual(await buffer(await blobs.get(sha256)), bytes);
});

test("中断和摘要不符不留下半件，再次上传坏内容不能覆盖好文件", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-blobs-"));
  const destination = lab.path;
  const downloads = createBlobs(destination);
  async function* interrupted() {
    yield bytes.subarray(0, 3);
    assert(!(await readdir(destination)).includes(sha256), "首块写入后不能提前发布成品");
    throw new Error("下载断开");
  }
  await assert.rejects(downloads.put(sha256, interrupted()), /下载断开/);
  await assert.rejects(downloads.put(sha256, Readable.from([bytes.subarray(1)])), /摘要不符/);
  assert.deepEqual(await readdir(destination), [], "失败不能发布成品或遗留半件");
  await downloads.put(sha256, Readable.from([bytes]));
  await assert.rejects(downloads.put(sha256, Readable.from([Buffer.from("bad")])), /摘要不符/);
  assert.deepEqual(await buffer(await downloads.get(sha256)), bytes);
  await assert.rejects(downloads.has("../" + sha256), /64 位/);
});
