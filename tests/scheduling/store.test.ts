import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { appendFile, cp, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { mock, test } from "node:test";
import { object } from "@just-run/contracts/values";
import { isLockConflict, lockStore } from "@just-run/paths/lock";
import { complete } from "../../plugins/service/state/snapshot.ts";
import { openStore, prepareSnapshot } from "../../plugins/service/state/store.ts";

const temporary = () => mkdtempDisposable(join(tmpdir(), "jr-store-"));
const json = async (file: string): Promise<unknown> => JSON.parse(await readFile(file, "utf8"));
const scheduled = (n: number) => ({ scheduler: { admissionVersion: 3 }, n });
function v1(data: object) {
  const body = JSON.stringify(data);
  return { format: 1, data: JSON.parse(body), checksum: hash("sha256", body) };
}

// 只接受打开阶段拒绝；不能把意外打开后关闭失败当成拒绝恢复。
async function rejectOpen(path: string, reason: RegExp | ((error: unknown) => boolean)) {
  let opened: Awaited<ReturnType<typeof openStore>> | undefined;
  try {
    await assert.rejects(async () => { opened = await openStore(path); }, reason);
  } finally {
    await opened?.close({ checkpoint: false });
  }
}

async function segment(path: string) {
  const names = await readdir(path + ".journal");
  assert.equal(names.length, 1, "只保留当前检查点的增量");
  return join(path + ".journal", names[0]);
}

async function copyRunning(source: string, target: string) {
  await cp(source, target);
  await cp(source + ".journal", target + ".journal", { recursive: true });
  return segment(target);
}

test("结算不重读不可变关系，替换、重排和清空后快照与完整 v1 一致", () => {
  const clean = { observes: ["工作"] };
  let reads = 0;
  const plan = { get clean() { reads++; return clean; } };
  const other = { clean: { dependsOn: ["准备"] } };
  const first = prepareSnapshot({ plans: [plan], step: 0 });
  assert(reads > 0, "首次编码须触达关系探针");
  reads = 0;
  const settled = prepareSnapshot({ plans: [plan], step: 1 }, first);
  assert.equal(reads, 0, "只改变进度时不应重新遍历关系");
  assert.deepEqual(JSON.parse(complete(settled)), v1({ plans: [{ clean }], step: 1 }));

  // 后缀替换时保留首项和长度，不能只凭它们复用旧计划。
  const replacement = { clean: { observes: ["复核"] } };
  let previous = settled;
  for (const plans of [[plan, other], [plan, replacement], [replacement, plan], [replacement], undefined]) {
    const data = { plans, step: 2 };
    previous = prepareSnapshot(data, previous);
    assert.deepEqual(JSON.parse(complete(previous)), v1(data));
  }
});

test("只复用宿主标记的定案回执；换位及同形可变项仍与完整 JSON 一致", () => {
  let reads = 0;
  const done = { status: "done", result: ["甲"] };
  const fixed = { get outcome() { reads++; return done; } };
  const mutable = { outcome: structuredClone(done) };
  const rows = new WeakMap<object, string | null>([[fixed, null]]);
  const first = prepareSnapshot({ batches: [{ items: [fixed, mutable] }] }, undefined, rows);
  assert(reads > 0);
  reads = 0;
  mutable.outcome.result[0] = "乙";
  const next = prepareSnapshot({ batches: [{ items: [mutable, fixed] }] }, first, rows);
  assert.equal(reads, 0);
  assert.deepEqual(JSON.parse(complete(next)), v1({ batches: [{ items: [mutable, { outcome: done }] }] }));
});

test("旧 JSON、排队前冻结和单写者", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "package.json");
  const content = '{ "name": "pkg", "jrJournal": "metadata" }\n';
  const store = await openStore(path);
  try {
    await rejectOpen(path, /独占状态文件/);
    const value = { v: 0 };
    const written = store.save(value);
    value.v++;
    await written;
    assert.deepEqual(await json(path), { v: 0 });
    await store.saveJson(content);
  } finally {
    await store.close();
  }
  await assert.rejects(store.saveJson("{}"), /已关闭/);
  assert.equal(await readFile(path, "utf8"), content);
  const plain = await openStore(path);
  try {
    assert.deepEqual(plain.saved, JSON.parse(content));
  } finally {
    await plain.close();
  }
});

test("借用路径锁只报告目标和监听原因，状态文件占用由存储解释", async () => {
  await using dir = await temporary();
  const target = join(dir.path, "project");
  const alias = join(dir.path, "alias");
  await mkdir(target);
  await symlink(target, alias, "junction");
  const path = join(await realpath(target), "package.json");
  {
    await using locks = new AsyncDisposableStack();
    async function hold(file: string) {
      const lock = await lockStore(file);
      locks.defer(lock.unlock);
      return lock.path;
    }
    assert.equal(await hold(join(alias, "package.json")), path);
    await hold(join(target, "other.json"));
    await assert.rejects(hold(path), error => {
      assert(error instanceof Error && error.message.includes(path));
      assert.doesNotMatch(error.message.replaceAll(path, ""), /调度器|状态文件|pnpm/);
      assert(error.cause instanceof Error && "code" in error.cause);
      assert.equal(error.cause.code, "EADDRINUSE");
      assert(isLockConflict(error));
      assert(!isLockConflict(new Error("另一项监听失败", { cause: error.cause })));
      return true;
    });
    await rejectOpen(path, error => {
      assert(error instanceof Error && error.message.includes(path));
      assert.match(error.message.replaceAll(path, ""), /独占状态文件/);
      assert(isLockConflict(error.cause));
      return true;
    });
    await writeFile(path, "{}");
  }
  const reopened = await openStore(path);
  try {
    assert.deepEqual(reopened.saved, {});
  } finally {
    await reopened.close();
  }
  await rejectOpen(join(path, "state"), error => {
    assert(error instanceof Error && error.message.includes(path));
    assert(!isLockConflict(error));
    assert("code" in error && error.code !== "EADDRINUSE");
    assert.doesNotMatch(error.message.replaceAll(path, ""), /独占|占用|调度器/);
    return true;
  });
});

test("空路径打开后才出现的文件不得被首次检查点覆盖", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  await writeFile(path, "其他写入方", { flag: "wx" });
  await assert.rejects(store.saveSnapshot(prepareSnapshot({ n: 1 })), /保存失败/);
  await assert.rejects(store.close(), /保存失败/);
  assert.equal(await readFile(path, "utf8"), "其他写入方");
  assert.deepEqual(await readdir(path + ".journal"), []);
});

test("从 v1 开始跨表增删、原位变更、残尾续写、定期和显式检查点", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const copy = join(dir.path, "restarted");
  const data = {
    batches: [{ id: "甲", items: [{ id: 1, result: "甲" }] }], revisions: [],
    scheduler: { admissionVersion: 3, state: { tasks: [{ id: "a", run: "原票" }] }, entries: [{ key: "a" }] },
    calls: [{ callId: "a", progress: "单号" }], sequences: { site: 1 }, triggers: undefined,
  };
  await writeFile(path, JSON.stringify(v1(data)));
  const store = await openStore(path);
  let log: string;
  try {
    assert.deepEqual(store.saved, v1(data));
    const first = store.saveSnapshot(prepareSnapshot(data));
    data.batches[0].items.push({ id: 2, result: '乙\n",{}' });
    data.calls.push({ callId: "b", progress: "1" });
    data.scheduler.state.tasks.push({ id: "b", run: "新票" });
    data.scheduler.entries.push({ key: "b" });
    const second = store.saveSnapshot(prepareSnapshot(data));
    data.batches[0].items.shift();
    data.calls.shift();
    data.scheduler.state.tasks.shift();
    data.scheduler.entries.shift();
    await Promise.all([first, second, store.saveSnapshot(prepareSnapshot(data))]);
    log = await copyRunning(path, copy);
  } finally {
    await store.close();
  }
  const expected = v1(data);
  assert.deepEqual(await json(path), expected);
  // 已刷盘但未发布的整行和半行都不能当成成功。下一次保存要从真正提交的位置续写。
  const committed = await readFile(log, "utf8");
  await appendFile(log, committed + '{"sequence":');
  const recovered = await openStore(copy, { checkpointEvery: 4 });
  const after = join(dir.path, "after");
  try {
    assert.deepEqual(recovered.saved, expected);
    data.calls[0].progress = "2";
    await recovered.saveSnapshot(prepareSnapshot(data));
    await copyRunning(copy, after);
    data.calls[0].progress = "3";
    await recovered.saveSnapshot(prepareSnapshot(data));
    const checkpoint = await json(copy);
    assert(object(checkpoint) && object(checkpoint.data));
    assert.deepEqual(checkpoint.data.calls, data.calls);
    await segment(copy);
    data.calls[0].progress = "4";
    await recovered.saveSnapshot(prepareSnapshot(data), { checkpoint: true });
    assert.deepEqual(await json(copy), v1(data));
  } finally {
    await recovered.close();
  }
  const resumed = await openStore(after);
  try {
    assert.partialDeepStrictEqual(resumed.saved, { data: { calls: [{ callId: "b", progress: "2" }] } });
  } finally {
    await resumed.close();
  }
});

test("已确认的前缀缺段、重复、截断、摘要损坏或文件丢失时拒绝恢复，修复后可重新独占", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const copy = join(dir.path, "copy");
  const store = await openStore(path);
  let log: string;
  try {
    for (let n = 0; n < 4; n++) await store.saveSnapshot(prepareSnapshot({ calls: [{ n }] }));
    log = await copyRunning(path, copy);
  } finally {
    await store.close();
  }
  const rows = (await readFile(log, "utf8")).trimEnd().split("\n");
  assert.equal(rows.length, 3);
  const intact = rows.join("\n") + "\n";
  for (const damaged of [
    [rows[0], rows[2], rows[2]].join("\n") + "\n",
    [rows[0], rows[0], rows[2]].join("\n") + "\n",
    intact.slice(0, -1),
    intact.replace("n\\\":3", "n\\\":9"),
  ]) {
    assert.notEqual(damaged, intact);
    await writeFile(log, damaged);
    await rejectOpen(copy, /读取失败/);
  }
  await writeFile(log, intact);
  const base = await readFile(copy, "utf8");
  const original: unknown = JSON.parse(base);
  assert(object(original));
  assert.partialDeepStrictEqual(original, { data: { calls: [{ n: 0 }] } });
  await writeFile(copy, JSON.stringify({ ...original, data: { calls: [{ n: 1 }] } }));
  await rejectOpen(copy, /读取失败/);
  await writeFile(copy, base);
  await cp(log, log + ".duplicate");
  await rejectOpen(copy, /读取失败/);
  await rename(log + ".duplicate", join(dir.path, "orphan"));
  for (const file of [copy, log]) {
    await rename(file, file + ".away");
    await rejectOpen(copy, /读取失败/);
    await rename(file + ".away", file);
  }
  const recovered = await openStore(copy);
  try {
    assert.deepEqual(recovered.saved, v1({ calls: [{ n: 3 }] }));
  } finally {
    await recovered.close();
  }
});

test("夹带旧调度记录的增量，即使摘要链和末条结果有效，也不能重放或认作已合并", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  try {
    for (const n of [0, 1, 2]) await store.saveSnapshot(prepareSnapshot(scheduled(n)));
  } finally {
    await store.close({ checkpoint: false });
  }
  const checkpoint: unknown = await json(path);
  assert(object(checkpoint) && typeof checkpoint.jrJournal === "string");
  const { jrJournal } = checkpoint;
  const rows = (await readFile(await segment(path), "utf8")).trimEnd().split("\n");
  const first: unknown = JSON.parse(rows[0]);
  const last: unknown = JSON.parse(rows[1]);
  assert(object(first) && object(last));
  assert.equal(first.admissionVersion, 3);
  assert.equal(last.admissionVersion, 3);

  // 每次只改一个协议边界，保持前序链接、末条摘要、长度和提交点一致。
  async function replaceLog(start: object, end: object) {
    const line = JSON.stringify(start);
    const tail = JSON.stringify({ ...end, previous: hash("sha256", line) });
    const body = line + "\n" + tail + "\n";
    const target = join(path + ".journal",
      [jrJournal, 2, Buffer.byteLength(body), hash("sha256", tail), "jsonl"].join("."));
    const log = await segment(path);
    await writeFile(log, body);
    await rename(log, target);
  }
  async function rejected(reason: RegExp) {
    const head = await readFile(path);
    const log = await segment(path);
    const body = await readFile(log);
    await rejectOpen(path, reason);
    assert.deepEqual(await readFile(path), head);
    assert.equal(await segment(path), log);
    assert.deepEqual(await readFile(log), body);
  }
  // 两条头标记均正常，实际交付的正文却换成旧协议。
  const switched = { ...scheduled(2), scheduler: { admissionVersion: 2 } };
  await replaceLog(first, { ...last, checksum: v1(switched).checksum, parts: [JSON.stringify(switched)] });
  await rejected(/准入版本/);

  // 最终正文正常，只有中途混入的旧记录缺少准入版本。
  await replaceLog({ ...first, admissionVersion: undefined }, last);
  await rejected(/准入版本/);
  // 完整主文件就位后，末条结果相符也不能代替调度增量的换代交接标记。
  const full = v1(scheduled(2));
  assert.equal(last.checksum, full.checksum);
  await writeFile(path, JSON.stringify(full));
  await rejected(/交接标记/);
});

test("磁盘丢件时连同排队的检查点一起拒绝；恢复原件后只读回确认过的数据", async () => {
  await using dir = await temporary();
  for (const fail of ["base", "rows"]) {
    const path = join(dir.path, fail);
    const store = await openStore(path);
    await store.saveSnapshot(prepareSnapshot({ n: 0 }));
    await store.saveSnapshot(prepareSnapshot({ n: 1 }));
    const file = fail === "base" ? path : await segment(path);
    await rename(file, file + ".away");
    if (fail === "base") await mkdir(file);
    const failed = store.saveSnapshot(prepareSnapshot({ n: 2 }));
    const queued = store.saveSnapshot(prepareSnapshot({ n: 3 }), { checkpoint: true });
    await Promise.all([failed, queued, store.close()].map(promise => assert.rejects(promise, /保存失败/)));
    if (fail === "base") await rename(file, file + ".obstruction");
    await rename(file + ".away", file);
    const recovered = await openStore(path);
    try {
      assert.deepEqual(recovered.saved, v1({ n: 1 }));
    } finally {
      await recovered.close();
    }
  }
});

// 目录冲突在写前已被拦截。只在原子发布的系统调用处注入故障，保留真实刷盘和恢复。
async function rejectRename(path: string, save: () => Promise<void>) {
  const target = await realpath(path);
  const move = rename;
  const failure = new Error("模拟改名失败");
  const injected = mock.method(fs, "rename", async (from: string, to: string) => {
    if (from === target || to === target) throw failure;
    return move(from, to);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(save(), error => {
      assert(error instanceof Error && error.cause === failure, "必须命中发布改名，不能因更早的故障通过");
      return true;
    });
  } finally {
    injected.mock.restore();
    syncBuiltinESMExports();
  }
}

test("正文刷盘后改名失败：恢复不能采纳完整但未发布的增量", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  const plan = { clean: { observes: ["工作"] } };
  const first = prepareSnapshot({ plans: [{ setup: { dependsOn: ["建单"] } }], page: 0 });
  const replacement = prepareSnapshot({ plans: [plan], page: 1 }, first);
  const committed = { plans: [plan], page: 2 };
  const settled = prepareSnapshot(committed, replacement);
  await store.saveSnapshot(first);
  await store.saveSnapshot(replacement);
  await store.saveSnapshot(settled);
  const next = prepareSnapshot({ plans: [{ clean: { dependsOn: ["准备"] } }], page: 3 }, settled);
  const prior = await segment(path);
  const published = await readFile(prior, "utf8");
  try {
    await rejectRename(prior, () => store.saveSnapshot(next));
  } finally {
    await assert.rejects(store.close(), /保存失败/);
  }
  const appended = (await readFile(prior, "utf8")).slice(published.length);
  assert(appended.endsWith("\n"), "故障发生前须已写完换单记录");
  assert.doesNotThrow(() => JSON.parse(appended), "未发布的增量本身须是完整记录");
  const recovered = await openStore(path);
  try {
    assert.deepEqual(recovered.saved, v1(committed));
  } finally {
    await recovered.close();
  }
});

test("完整换代中断：主文件提交前按旧代续接，提交后认新快照，不能换成其他合法 v1", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  for (const n of [0, 1]) await store.saveSnapshot(prepareSnapshot(scheduled(n)));
  try {
    await rejectRename(path, () => store.saveSnapshot(prepareSnapshot(scheduled(2)), { checkpoint: true }));
  } finally {
    await assert.rejects(store.close(), /保存失败/);
  }
  const prior = await openStore(path);
  try {
    assert.deepEqual(prior.saved, v1(scheduled(1)));
  } finally {
    await prior.close({ checkpoint: false });
  }
  await writeFile(path, JSON.stringify(v1(scheduled(0))));
  await rejectOpen(path, /读取失败/);
  // 复现主文件已经切换、旧增量尚未清理的另一个中断点。
  await writeFile(path, JSON.stringify(v1(scheduled(2))));
  const next = await openStore(path);
  try {
    assert.deepEqual(next.saved, v1(scheduled(2)));
    await next.saveSnapshot(prepareSnapshot(scheduled(3)));
    await segment(path);
  } finally {
    await next.close();
  }
});

test("非调度数据的旧合并遗留增量，只有末条已提交结果与 v1 相符时才接受", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  let log: string;
  try {
    for (const n of [0, 1, 2]) await store.saveSnapshot(prepareSnapshot({ n }));
    log = await segment(path);
    await cp(log, join(dir.path, basename(log)));
  } finally {
    await store.close();
  }
  await cp(join(dir.path, basename(log)), log);
  const merged = await openStore(path);
  try {
    assert.deepEqual(merged.saved, v1({ n: 2 }));
  } finally {
    await merged.close({ checkpoint: false });
  }
  await writeFile(path, JSON.stringify(v1({ n: 1 })));
  await rejectOpen(path, /读取失败/);
});
