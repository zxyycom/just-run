import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs, { mkdtempDisposable, readFile, readdir, unlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { openBlocks } from "../blocks.ts";
import { withStore } from "../store.ts";

function configure(t, root, rotate = "1") {
  for (const [name, value] of Object.entries({ JR_SYSTEM_MONITOR_ROOT: root, JR_SYSTEM_MONITOR_ROTATE: rotate })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

const block = (session, index) => session + "-" + String(index).padStart(8, "0") + ".jsonl.gz";
const gaps = async root => JSON.parse(await readFile(join(root, ".gaps.json"), "utf8"));
async function seal(store, index) {
  await store.append("host", 100 + index, index, { freeBytes: 1024 });
  await store.flush();
}

async function duringRename(t, before, work) {
  const move = fs.rename;
  const stub = t.mock.method(fs, "rename", async (from, to) => {
    await before(from, to);
    return move(from, to);
  });
  syncBuiltinESMExports();
  try {
    await work();
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
}

test("轮转只在显式开启时生效，满额后默认保留封块", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-full-"));
  configure(t, lab.path, "0");
  let session;
  await assert.rejects(withStore(async store => {
    session = store.session;
    await seal(store, 0);
    await seal(store, 1);
  }, 180), /容量上限/);
  assert.deepEqual(await readdir(lab.path), [block(session, 0)]);
  const data = await readFile(join(lab.path, block(session, 0)));
  assert.equal(JSON.parse(gunzipSync(data)).seq, 0);
});

test("两块窗口先利用确认清收的空间，缺口不跨已收块，重启续记而序号重置", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-roll-"));
  const root = lab.path;
  configure(t, root);
  const first = await withStore(async store => {
    await seal(store, 0);
    await seal(store, 1);
    await unlink(join(root, block(store.session, 1)));
    await seal(store, 2);
    const sealed = (await readdir(root)).filter(name => name.endsWith(".gz"));
    assert.deepEqual(sealed.sort(), [block(store.session, 0), block(store.session, 2)]);
    for (const i of [3, 4, 5]) await seal(store, i);
    return store.stats();
  }, 300);
  const { session } = first;
  assert.equal(first.chunks, 6);
  assert.ok(first.compressedBytes > 300);
  assert.deepEqual(await gaps(root), [{ session, first: 0, last: 0 }, { session, first: 2, last: 3 }]);
  await utimes(join(root, block(session, 4)), 100, 100);
  const next = await withStore(async store => {
    await seal(store, 0);
    return store.session;
  }, 300);
  assert.notEqual(next, session);
  assert.deepEqual(await gaps(root), [{ session, first: 0, last: 0 }, { session, first: 2, last: 4 }]);
  const files = [block(session, 5), block(next, 0)];
  assert.deepEqual((await readdir(root)).sort(), [".gaps.json", ...files].sort());
  const data = await Promise.all(files.map(name => readFile(join(root, name))));
  assert.ok(data[0].length + data[1].length <= 300);
  assert.deepEqual(data.map(buf => JSON.parse(gunzipSync(buf)).seq), [5, 0]);
});

test("旧块按修改时间先于当前会话回收，逆序相邻块也合并，刚好够用即止", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-order-"));
  const root = lab.path;
  const old = randomUUID(), current = randomUUID();
  // 只测盘点与回收，三个等长文件分别标记为当前块、旧块 1、旧块 0。
  for (const [session, index, time] of [[current, 0, 100], [old, 1, 200], [old, 0, 300]]) {
    const file = join(root, block(session, index));
    await writeFile(file, "x");
    await utimes(file, time, time);
  }
  const { reclaim } = await openBlocks(root, current, 3, true);
  await reclaim(1);
  assert.deepEqual(await gaps(root), [{ session: old, first: 1, last: 1 }]);
  await reclaim(2);
  assert.deepEqual(await gaps(root), [{ session: old, first: 0, last: 1 }]);
  assert.deepEqual((await readdir(root)).sort(), [".gaps.json", block(current, 0)]);
});

test("已盘点的最老块被接收方抢先删除时，不误报缺口也不多删", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-race-"));
  configure(t, lab.path);
  let acknowledged = false;
  const session = await withStore(async store => {
    await seal(store, 0);
    await seal(store, 1);
    const oldest = join(lab.path, block(store.session, 0));
    // 把确认清收放在盘点之后、回收提交之前，不靠定时等待碰撞。
    await duringRename(t, async from => {
      if (from === oldest) {
        await unlink(oldest);
        acknowledged = true;
      }
    }, () => seal(store, 2));
    return store.session;
  }, 300);
  assert.ok(acknowledged);
  assert.deepEqual((await readdir(lab.path)).sort(), [block(session, 1), block(session, 2)]);
});

test("缺口发布失败后取消收尾不再回收，重开只补记失败前已认领的块", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-fault-"));
  const root = lab.path;
  configure(t, root);
  const fault = new Error("缺口发布中断");
  let session;
  await assert.rejects(withStore(async store => {
    session = store.session;
    await seal(store, 0);
    await seal(store, 1);
    try {
      await duringRename(t, (_, to) => {
        if (to === join(root, ".gaps.json")) throw fault;
      }, () => seal(store, 2));
    } finally {
      await store.append("state", 103, 3, { event: "cancelled" });
    }
  }, 300), error => error === fault);
  await withStore(async () => {});
  assert.deepEqual(await gaps(root), [{ session, first: 0, last: 0 }]);
  assert.deepEqual((await readdir(root)).sort(), [".gaps.json", block(session, 1)]);
});

test("回收重放幂等，清理未发布块，缺口只保留最近 512 段", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-gaps-"));
  const root = lab.path;
  configure(t, root);
  const session = randomUUID();
  const file = join(root, block(session, 0));
  const previous = randomUUID();
  const history = Array.from({ length: 512 }, (_, i) => ({ session: previous, first: i * 2, last: i * 2 }));
  await writeFile(join(root, ".gaps.json"), JSON.stringify(history));
  await writeFile(file + ".evict.tmp", "sealed");
  await writeFile(join(root, ".gaps.json.tmp"), "[");
  await writeFile(join(root, block(session, 1) + ".tmp"), "partial");
  await withStore(async () => {});
  const expected = [...history.slice(1), { session, first: 0, last: 0 }];
  assert.deepEqual(await gaps(root), expected);
  // 缺口已经发布、暂存还来不及清理的另一处退出点。
  await writeFile(file + ".evict.tmp", "sealed");
  await withStore(async () => {});
  assert.deepEqual(await gaps(root), expected);
  assert.deepEqual(await readdir(root), [".gaps.json"]);
});

test("轮转保留旧式标记和其他端点的占用凭据", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-marker-"));
  configure(t, lab.path);
  const lock = join(lab.path, ".recording");
  for (const marker of [randomUUID(), "rotate:" + "a".repeat(64)]) {
    await writeFile(lock, marker);
    await assert.rejects(withStore(async () => assert.fail("不能接管未知写者")), /已占用/);
    assert.equal(await readFile(lock, "utf8"), marker);
  }
});

test("活跃进程不可抢占，意外退出后换会话并保留原有封块", {
  skip: !["linux", "win32"].includes(process.platform), timeout: 10000,
}, async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-restart-"));
  configure(t, lab.path);
  const lock = join(lab.path, ".recording");
  const child = fork(new URL("./fixtures/record.mjs", import.meta.url), { timeout: 6000 });
  const closed = once(child, "close");
  let previous, marker;
  try {
    [previous] = await once(child, "message", { signal: AbortSignal.timeout(4000) });
    marker = await readFile(lock);
    await assert.rejects(withStore(async () => {}), /已占用/);
    assert.deepEqual(await readFile(lock), marker);
  } finally {
    child.kill();
    await closed;
  }
  assert.deepEqual(await readFile(lock), marker);
  const next = await withStore(async store => {
    await seal(store, 0);
    return store.session;
  });
  assert.notEqual(next, previous);
  assert.deepEqual((await readdir(lab.path)).sort(), [block(previous, 0), block(next, 0)].sort());
});
