import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { appendFile, cp, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("计划数量和首项不变时仍须保存后项的新前置", () => {
  const first = { clean: { observes: ["工作"] } };
  const previous = prepareSnapshot({ plans: [first, { next: { dependsOn: ["准备"] } }] });
  const data = { plans: [first, { next: { dependsOn: ["复核"] } }] };
  assert.deepEqual(JSON.parse(complete(prepareSnapshot(data, previous))), v1(data));
});

test("定案回执换位后，同形可变项仍须写入最新结果", () => {
  const fixed = { outcome: { status: "done", result: ["甲"] } };
  const mutable = structuredClone(fixed);
  const rows = new WeakMap<object, string | null>([[fixed, null]]);
  const first = prepareSnapshot({ batches: [{ items: [fixed, mutable] }] }, undefined, rows);
  mutable.outcome.result[0] = "乙";
  const data = { batches: [{ items: [mutable, fixed] }] };
  assert.deepEqual(JSON.parse(complete(prepareSnapshot(data, first, rows))), v1(data));
});

test("路径别名不能绕过独占；只有真实锁冲突才报告占用", async () => {
  await using dir = await temporary();
  const target = join(dir.path, "project");
  const alias = join(dir.path, "alias");
  await mkdir(target);
  await symlink(target, alias, "junction");
  const path = join(target, "state");
  const lock = await lockStore(join(alias, "state"));
  try {
    await rejectOpen(path, error => {
      assert(error instanceof Error && error.cause instanceof Error && isLockConflict(error.cause));
      assert.match(error.message, /独占状态文件/);
      assert(!isLockConflict(new Error("其他监听失败", { cause: error.cause.cause })));
      return true;
    });
  } finally {
    await lock.unlock();
  }
  await writeFile(path, "{}");
  const reopened = await openStore(path);
  await reopened.close();
  await rejectOpen(join(path, "state"), error => {
    assert(error instanceof Error && "code" in error && !isLockConflict(error));
    assert.doesNotMatch(error.message, /独占状态文件/);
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

test("跨表增删后从已提交的进度续写，不把残尾带入下一次检查点", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const data = {
    batches: [{ id: "甲", items: [{ id: 1, result: "甲" }] }], revisions: [],
    scheduler: { admissionVersion: 3, state: { tasks: [{ id: "a", run: "原票" }] }, entries: [{ key: "a" }] },
    calls: [{ callId: "a", progress: "单号" }], sequences: { site: 1 }, triggers: undefined,
  };
  await writeFile(path, JSON.stringify(v1(data)));
  const store = await openStore(path);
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
  } finally {
    await store.close({ checkpoint: false });
  }
  // 已刷盘但未发布的整行和半行都不能当成成功。下一次保存要从真正提交的位置续写。
  const log = await segment(path);
  const committed = await readFile(log, "utf8");
  await appendFile(log, committed + '{"sequence":');
  const recovered = await openStore(path);
  try {
    assert.deepEqual(recovered.saved, v1(data));
    data.calls[0].progress = "2";
    await recovered.saveSnapshot(prepareSnapshot(data));
  } finally {
    await recovered.close({ checkpoint: false });
  }
  const resumed = await openStore(path, { checkpointEvery: 4 });
  try {
    assert.deepEqual(resumed.saved, v1(data));
    data.calls[0].progress = "3";
    await resumed.saveSnapshot(prepareSnapshot(data));
    assert.partialDeepStrictEqual(await json(path), { format: 2, data: { calls: data.calls } });
    await segment(path);
  } finally {
    await resumed.close();
  }
  assert.deepEqual(await json(path), v1(data));
});

test("已确认的前缀缺段、重复、截断、摘要损坏或文件丢失时拒绝恢复，修复后可重新独占", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  try {
    for (let n = 0; n < 4; n++) await store.saveSnapshot(prepareSnapshot({ calls: [{ n }] }));
  } finally {
    await store.close({ checkpoint: false });
  }
  const log = await segment(path);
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
    await rejectOpen(path, /读取失败/);
  }
  await writeFile(log, intact);
  const base = await readFile(path, "utf8");
  const original: unknown = JSON.parse(base);
  assert(object(original));
  await writeFile(path, JSON.stringify({ ...original, data: { calls: [{ n: 1 }] } }));
  await rejectOpen(path, /读取失败/);
  await writeFile(path, base);
  await cp(log, log + ".duplicate");
  await rejectOpen(path, /读取失败/);
  await rename(log + ".duplicate", join(dir.path, "orphan"));
  for (const file of [path, log]) {
    await rename(file, file + ".away");
    await rejectOpen(path, /读取失败/);
    await rename(file + ".away", file);
  }
  const recovered = await openStore(path);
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
