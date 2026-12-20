// node workflows/store.ts。只破坏本次临时目录中的合成快照。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { appendFile, cp, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { mock, test } from "node:test";
import { lockStore, openStore, prepareSnapshot } from "../src/store.ts";

const temporary = () => mkdtempDisposable(join(tmpdir(), "jr-store-"));
const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));
function v1(data: object) {
  const body = JSON.stringify(data);
  return { format: 1, data: JSON.parse(body), checksum: hash("sha256", body) };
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

test("结算复用不可变关系，换单后的增量仍还原为同一份完整快照", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  let reads = 0;
  const plan = { get clean() { reads++; return { observes: ["工作"] }; } };
  const other = { clean: { dependsOn: ["准备"] } };
  let previous: ReturnType<typeof prepareSnapshot> | undefined;
  try {
    for (const [step, plans] of [[plan], [plan], [other], [other, plan], [plan, other], undefined].entries()) {
      const data = { plans, step };
      const next = prepareSnapshot(data, previous);
      if (step === 0) assert.equal(reads, 1);
      if (step === 1) assert.equal(reads, 0, "只变进度时不再读取关系");
      await store.saveSnapshot(next);
      previous = next;
      const copy = join(dir.path, "copy-" + step);
      await copyRunning(path, copy);
      const restored = await openStore(copy);
      try {
        assert.deepEqual(restored.saved, v1(data));
      } finally {
        await restored.close();
      }
      reads = 0;
    }
  } finally {
    await store.close();
  }
});

test("旧 JSON、排队前冻结、单写者和借锁者自己更新文件", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "package.json");
  const content = '{ "name": "pkg", "jrJournal": "metadata" }\n';
  const store = await openStore(path);
  try {
    await assert.rejects(openStore(path), /独占/);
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
  const guard = await lockStore(path);
  try {
    await assert.rejects(openStore(path), /独占/);
    await writeFile(path, "{}");
  } finally {
    await guard.unlock();
  }
  assert.deepEqual(await json(path), {});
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
    scheduler: { state: { tasks: [{ id: "a", run: "原票" }] }, entries: [{ key: "a" }] },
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
    assert.deepEqual((await json(copy)).data.calls, data.calls);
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
    await assert.rejects(openStore(copy), /读取失败/);
  }
  await writeFile(log, intact);
  const base = await readFile(copy, "utf8");
  const modified = JSON.parse(base);
  modified.data.calls[0].n = 1;
  await writeFile(copy, JSON.stringify(modified));
  await assert.rejects(openStore(copy), /读取失败/);
  await writeFile(copy, base);
  await cp(log, log + ".duplicate");
  await assert.rejects(openStore(copy), /读取失败/);
  await rename(log + ".duplicate", join(dir.path, "orphan"));
  for (const file of [copy, log]) {
    await rename(file, file + ".away");
    await assert.rejects(openStore(copy), /读取失败/);
    await rename(file + ".away", file);
  }
  const recovered = await openStore(copy);
  try {
    assert.deepEqual(recovered.saved, v1({ calls: [{ n: 3 }] }));
  } finally {
    await recovered.close();
  }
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
      assert.match(error.message, /保存失败/);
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
  const next = prepareSnapshot({ order: 17, page: 2 });
  await store.saveSnapshot(prepareSnapshot({ order: 17, page: 1 }));
  const prior = await segment(path);
  try {
    await rejectRename(prior, () => store.saveSnapshot(next));
  } finally {
    await assert.rejects(store.close(), /保存失败/);
  }
  assert((await readFile(prior, "utf8")).endsWith("\n"), "必须确实写出了完整记录");
  const recovered = await openStore(path);
  try {
    assert.deepEqual(recovered.saved, v1({ order: 17, page: 1 }));
  } finally {
    await recovered.close();
  }
});

test("完整换代中断：主文件提交前按旧代续接，提交后认新快照，不能换成其他合法 v1", async () => {
  await using dir = await temporary();
  const path = join(dir.path, "state");
  const store = await openStore(path);
  for (const n of [0, 1]) await store.saveSnapshot(prepareSnapshot({ n }));
  try {
    await rejectRename(path, () => store.saveSnapshot(prepareSnapshot({ n: 2 }), { checkpoint: true }));
  } finally {
    await assert.rejects(store.close(), /保存失败/);
  }
  const prior = await openStore(path);
  try {
    assert.deepEqual(prior.saved, v1({ n: 1 }));
  } finally {
    await prior.close({ checkpoint: false });
  }
  await writeFile(path, JSON.stringify(v1({ n: 0 })));
  await assert.rejects(openStore(path).then(s => s.close()), /读取失败/);
  // 复现主文件已经切换、旧增量尚未清理的另一个中断点。
  await writeFile(path, JSON.stringify(v1({ n: 2 })));
  const next = await openStore(path);
  try {
    assert.deepEqual(next.saved, v1({ n: 2 }));
    await next.saveSnapshot(prepareSnapshot({ n: 3 }));
    await segment(path);
  } finally {
    await next.close();
  }
});

test("旧版合并遗留的增量，只有末条已提交结果与 v1 相符时才接受", async () => {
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
  await assert.rejects(openStore(path).then(s => s.close()), /读取失败/);
});
