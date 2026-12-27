import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtempDisposable, readdir, unlink, writeFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { nested } from "@just-run/contracts/slots";
import { expandUnscheduled } from "../../plugins/dsl/tasks.ts";
import { createBlobs } from "../../plugins/service/state/blobs.ts";
import { prepareInputs } from "../../plugins/inputs/inputs.ts";

const bytes = Buffer.concat([Buffer.alloc(160_000, 52), Buffer.from("end")]);
const sha256 = hash("sha256", bytes);
const ref = { sha256, size: bytes.length };
const slots = { render: ["/media/*/from"], inner: ["/asset"], plain: [] };
const file = (name: string) => ({ run: { $render: { media: [{ from: { $file: name } }] } } });
const resolved = { run: { $render: { media: [{ from: ref }] } } };

async function files(t: TestContext) {
  const lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  t.after(() => lab.remove());
  const base = lab.path;
  await writeFile(join(base, "a"), bytes);
  await writeFile(join(base, "b"), bytes);
  return { base, root: join(base, "blobs") };
}

async function reopen(t: TestContext) {
  const { base, root } = await files(t);
  await createBlobs(root).put(sha256, Readable.from([bytes]));
  const restored = createBlobs(root);
  const transfers: string[] = [];
  async function supply(id: string, path: string) {
    if (await restored.has(id)) return;
    transfers.push(id);
    await restored.put(id, createReadStream(path));
  }
  return { base, root, restored, supply, transfers };
}

test("同内容的两条请求并发补件，只发布一份可读的完整文件", async (t) => {
  const { base, root } = await files(t);
  const blobs = createBlobs(root);
  // 独立请求都先看到缺件，再同时开始传入。
  const paths = ["a", "b"];
  const ready = Promise.withResolvers<void>();
  let arrivals = 0;
  const requests = paths.map(name =>
    prepareInputs(file(name), slots, async (id, path) => {
      assert.equal(await blobs.has(id), false);
      if (++arrivals === paths.length) ready.resolve();
      await ready.promise;
      assert.deepEqual(await blobs.put(id, createReadStream(path)), ref);
    }, base).finally(ready.resolve)); // 任一路提前失败或漏传，也让另一路结束后再清理。
  const results = await Promise.allSettled(requests);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
    assert.deepEqual(result.value, resolved);
  }
  assert.equal(arrivals, paths.length);
  assert.deepEqual(await readdir(root), [sha256]);
  assert.deepEqual(await buffer(await blobs.get(sha256)), bytes);
});

test("整批预检通过才解析已授权槽位；异名同内容在同一批只补一次", async (t) => {
  const { base } = await files(t);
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
  assert.throws(() => expandUnscheduled(request, new Map()), /\/schedule/, "纯展开不能丢弃合法的调度要求");
  await assert.rejects(prepareInputs({ ...request, schedule: { priority: 0 } }, slots, supply, base, sources),
    /\/schedule\/priority/);
  await assert.rejects(prepareInputs({ ...request, schedule: null }, slots, supply, base, sources),
    /\/schedule.*对象/);
  const relations = { first: { observes: ["second"] }, second: { dependsOn: ["first"] } };
  await assert.rejects(prepareInputs({ ...request, schedule: { relations } }, slots, supply, base, sources),
    /\/schedule\/relations.*循环/);
  assert.equal(lookups.length, 0, "调度字段和前置关系必须在读取内容前核对");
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

test("内容引用无需传输；重开后复用有效文件，父槽位不越过子实例的声明", async (t) => {
  const { base, supply, transfers } = await reopen(t);
  // 引用的是已准备的内容，不是需要再次解析的本地路径。
  const reused = await prepareInputs({
    defs: { source: ref },
    run: { $render: { media: [{ from: { $ref: "#/defs/source" } }] } },
    variants: { preview: {}, full: {} },
  }, slots, async () => assert.fail("传内容引用不能重新补件"), base);
  assert.deepEqual(reused, { tasks: ["preview", "full"].map(id => ({ id, ...resolved })) });
  const missing = { $file: "never-read" };
  const plain = { id: "raw", run: { $plain: { priority: 0, media: [{ from: missing }] } } };
  const child = { from: { $plain: { from: missing } } };
  const mixed = { run: { $render: { media: [structuredClone(child), { from: { $file: "a" } }] } } };
  assert.deepEqual(await prepareInputs(mixed, {
    render: ["/media/*/from/$plain/from", "/media/*/from"], plain: [],
  }, supply, base), { run: { $render: { media: [child, { from: ref }] } } }, "父实例只能替换子调用外的附件");
  assert.deepEqual(await prepareInputs({ tasks: [structuredClone(plain), { id: "ok", ...file("a") }] }, slots, supply, base),
    { tasks: [plain, { id: "ok", ...resolved }] });
  assert.deepEqual(transfers, []);
});

test("交接只在实际调用处停下；普通槽位检查仍按全部声明校验", () => {
  const render = ["/rows/0/via/$inner/src", "/rows/*/via", "/rows/*/via/src"];
  const child = { $inner: { src: { $file: "sample", label: 3 } } };
  const source = { $file: "a" };
  const input = { rows: [{ via: child }, { via: { src: source } }] };
  assert.throws(() => nested({ slots: render }, input), /rows\/0\/via\/\$inner\/src.*单键/);
  for (const slots of [render, render.toReversed()]) {
    const calls = nested({ slots }, input, "nearest");
    assert.equal(calls.size, 2);
    assert.equal(calls.get(child)?.action, "inner");
    assert.equal(calls.get(source)?.path, "/rows/1/via/src");
  }
});

test("缺件和等长损坏都先拒绝读取，再按原摘要补件", async (t) => {
  const { base, root, restored, supply, transfers } = await reopen(t);
  const path = join(root, sha256);
  for (const damage of ["缺件", "同大小损坏"]) {
    if (damage === "缺件") await unlink(path);
    else await writeFile(path, Buffer.alloc(bytes.length));
    assert.equal(await restored.has(sha256), false);
    await assert.rejects(restored.get(sha256), /缺失或损坏/);
    assert.deepEqual(await prepareInputs(file("a"), slots, supply, base), resolved);
    assert.deepEqual(await buffer(await restored.get(sha256)), bytes);
  }
  assert.deepEqual(transfers, [sha256, sha256]);
});

test("同一路径在解析期间等长换内容，第二项不能误用旧摘要", async (t) => {
  const { base, supply, transfers } = await reopen(t);
  const changed = Buffer.alloc(bytes.length, 53);
  const next = { sha256: hash("sha256", changed), size: changed.length };
  const swapped = await prepareInputs({ tasks: [
    { id: "before", ...file("a") }, { id: "after", run: { $inner: { asset: { $library: "replacement" } } } },
  ] }, slots, supply, base, { library: async () => { await writeFile(join(base, "a"), changed); return "a"; } });
  assert.deepEqual(swapped, { tasks: [
    { id: "before", ...resolved }, { id: "after", run: { $inner: { asset: next } } },
  ] });
  assert.deepEqual(transfers, [next.sha256]);
});

test("中断和摘要不符不留下半件，再次上传坏内容不能覆盖好文件", async (t) => {
  const { base } = await files(t);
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
  await downloads.put(sha256, Readable.from([bytes]));
  await assert.rejects(downloads.put(sha256, Readable.from([Buffer.from("bad")])), /摘要不符/);
  assert.deepEqual(await buffer(await downloads.get(sha256)), bytes);
  await assert.rejects(downloads.has("../" + sha256), /64 位/);
});
