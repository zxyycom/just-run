import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs, { mkdtempDisposable, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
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
  await store.append("host", index, index, { freeBytes: 1024 });
  await store.flush();
}

test("轮转只在显式开启时生效，满额后默认保留封块", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-full-"));
  configure(t, lab.path, "0");
  const session = await withStore(async store => {
    await seal(store, 0);
    await assert.rejects(seal(store, 1), /容量上限/);
    return store.session;
  }, 180);
  assert.deepEqual(await readdir(lab.path), [block(session, 0)]);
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
    assert.deepEqual((await readdir(root)).sort(), [".recording", block(store.session, 0), block(store.session, 2)]);
    for (const i of [3, 4, 5]) await seal(store, i);
    return store.stats();
  }, 300);
  const { session } = first;
  assert.equal(first.chunks, 6);
  assert.ok(first.compressedBytes > 300);
  assert.deepEqual(await gaps(root), [{ session, first: 0, last: 0 }, { session, first: 2, last: 3 }]);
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

test("已盘点的最老块被接收方抢先删除时，不误报缺口也不多删", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-race-"));
  configure(t, lab.path);
  const session = await withStore(async store => {
    await seal(store, 0);
    await seal(store, 1);
    const oldest = join(lab.path, block(store.session, 0));
    const move = fs.rename;
    // 把确认清收放在盘点之后、回收提交之前，不靠定时等待碰撞。
    const stub = t.mock.method(fs, "rename", async (from, to) => {
      if (from === oldest) await unlink(oldest);
      return move(from, to);
    });
    syncBuiltinESMExports();
    try {
      await seal(store, 2);
    } finally {
      stub.mock.restore();
      syncBuiltinESMExports();
    }
    return store.session;
  }, 300);
  assert.deepEqual((await readdir(lab.path)).sort(), [block(session, 1), block(session, 2)]);
});

test("回收中断后补记一次，忽略未封块，缺口只保留最近 512 段", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-gaps-"));
  const root = lab.path;
  configure(t, root);
  const session = await withStore(async store => {
    await seal(store, 0);
    return store.session;
  });
  const file = join(root, block(session, 0));
  const content = await readFile(file);
  const history = Array.from({ length: 512 }, () => ({ session: randomUUID(), first: 0, last: 1 }));
  await writeFile(join(root, ".gaps.json"), JSON.stringify(history));
  await rename(file, file + ".evict.tmp");
  await writeFile(join(root, ".gaps.json.tmp"), "[");
  await writeFile(join(root, block(session, 1) + ".tmp"), content);
  await withStore(async () => {});
  const expected = [...history.slice(1), { session, first: 0, last: 0 }];
  assert.deepEqual(await gaps(root), expected);
  // 缺口已经发布、暂存还来不及清理的另一处退出点。
  await writeFile(file + ".evict.tmp", content);
  await withStore(async () => {});
  assert.deepEqual(await gaps(root), expected);
  assert.deepEqual(await readdir(root), [".gaps.json"]);
});

test("活跃进程不可抢占，意外退出后换会话；旧式占用凭据不自动清理", {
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
  await writeFile(lock, previous);
  await assert.rejects(withStore(async () => {}), /已占用/);
  assert.equal(await readFile(lock, "utf8"), previous);
});
