import assert from "node:assert/strict";
import { existsSync, linkSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readMetrics, writeMetrics } from "../../packages/metrics/index.ts";

test("只读缺库不留目录；两位写入者共存，零值与缺库不同", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-count-"));
  const file = join(dir.path, "nested", "stats.sqlite");
  assert.deepEqual(readMetrics(file, () => assert.fail()), { available: false });
  assert.equal(existsSync(join(dir.path, "nested")), false);

  writeMetrics({ file, timeoutMs: 200 }, db => {
    db.exec("CREATE TABLE counts (n INTEGER); INSERT INTO counts VALUES (0)");
  });
  writeMetrics({ file, timeoutMs: 0 }, db => {
    db.exec("CREATE TABLE events (id INTEGER)");
  });
  const result = readMetrics(file, db => {
    assert.throws(() => db.exec("DROP TABLE events"), /readonly/i);
    return db.prepare("SELECT n FROM counts").get()?.n;
  });
  assert.deepEqual(result, { available: true, value: 0 });
});

test("只接受本机绝对路径和独立普通文件，在创建目录前拒绝无效预算", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-file-"));
  const file = join(dir.path, "stats.sqlite");
  assert.throws(() => readMetrics("relative.db", () => 0), /绝对路径/);
  assert.throws(() => writeMetrics({ file, timeoutMs: -1 }, () => {}), /timeoutMs/);
  assert.equal(existsSync(file), false);
  assert.throws(() => writeMetrics({ file: dir.path, timeoutMs: 0 }, () => {}), /普通文件/);
  writeMetrics({ file, timeoutMs: 0 }, () => {});
  linkSync(file, join(dir.path, "alias"));
  assert.throws(() => readMetrics(file, () => 0), /普通文件/);
  assert.throws(() => writeMetrics({ file, timeoutMs: 0 }, () => {}), /普通文件/);
});

test("写锁冲突只尝试一次；回调抛错后释放未提交事务与连接", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-lock-"));
  const file = join(dir.path, "stats.sqlite");
  using peer = new DatabaseSync(file);
  peer.exec("CREATE TABLE events (id INTEGER); BEGIN IMMEDIATE");
  let calls = 0;
  const target = { file, timeoutMs: 0 };
  assert.throws(() => writeMetrics(target, db => {
    calls++;
    db.exec("INSERT INTO events VALUES (1)");
  }), /locked/);
  assert.equal(calls, 1);
  peer.exec("ROLLBACK");
  assert.throws(() => writeMetrics(target, db => {
    db.exec("BEGIN IMMEDIATE; INSERT INTO events VALUES (2)");
    throw new Error("中断");
  }), /中断/);
  peer.exec("INSERT INTO events VALUES (3)");
  assert.deepEqual(peer.prepare("SELECT id FROM events").all().map(row => row.id), [3]);
});
