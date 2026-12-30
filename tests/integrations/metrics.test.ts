import assert from "node:assert/strict";
import { existsSync, linkSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readMetrics, writeMetrics } from "../../plugins/extensions/metrics/index.ts";

test("只读缺库不留目录，写入后能只读零值，读写完成关闭短连接", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-count-"));
  const file = join(dir.path, "nested", "stats.sqlite");
  assert.deepEqual(readMetrics(file, () => assert.fail()), { available: false });
  assert.equal(existsSync(join(dir.path, "nested")), false);

  let connection: DatabaseSync | undefined;
  writeMetrics({ file, timeoutMs: 200 }, db => {
    connection = db;
    assert.equal(db.prepare("PRAGMA busy_timeout").get()?.timeout, 200);
    db.exec("CREATE TABLE counts (n INTEGER); INSERT INTO counts VALUES (0)");
  });
  assert.equal(connection?.isOpen, false);
  assert.throws(() => readMetrics(file, db => {
    connection = db;
    db.exec("DROP TABLE counts");
  }), /readonly/i);
  assert.equal(connection?.isOpen, false);
  const result = readMetrics(file, db => {
    connection = db;
    return db.prepare("SELECT n FROM counts").get()?.n;
  });
  assert.equal(connection?.isOpen, false);
  assert.deepEqual(result, { available: true, value: 0 });
});

test("只接受本机绝对路径和独立普通文件，在创建目录前拒绝无效预算", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-file-"));
  const nested = join(dir.path, "nested");
  const file = join(nested, "stats.sqlite");
  assert.throws(() => readMetrics("relative.db", () => 0), /绝对路径/);
  assert.throws(() => writeMetrics({ file, timeoutMs: -1 }, () => assert.fail()), /timeoutMs/);
  assert.equal(existsSync(nested), false);
  writeMetrics({ file, timeoutMs: 0 }, () => {});
  linkSync(file, join(nested, "alias"));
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
