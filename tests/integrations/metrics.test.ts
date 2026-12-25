import assert from "node:assert/strict";
import { existsSync, linkSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readMetrics, writeMetrics } from "../../plugins/extensions/metrics/index.ts";

test("只读缺库不留目录；两位写入者共存，零值与缺库不同", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-count-"));
  const file = join(dir.path, "nested", "stats.sqlite");
  assert.deepEqual(readMetrics(file, () => assert.fail()), { available: false });
  assert.equal(existsSync(join(dir.path, "nested")), false);

  writeMetrics({ file, timeoutMs: 200 }, db => {
    db.exec("CREATE TABLE counts (n INTEGER); INSERT INTO counts VALUES (0)");
  });
  writeMetrics({ file, timeoutMs: 0 }, db => {
    db.exec("CREATE TABLE events (id INTEGER); INSERT INTO events VALUES (7)");
  });
  const result = readMetrics(file, db => {
    assert.throws(() => db.exec("DROP TABLE events"), /readonly/i);
    return {
      count: db.prepare("SELECT n FROM counts").get()?.n,
      event: db.prepare("SELECT id FROM events").get()?.id,
    };
  });
  assert.deepEqual(result, { available: true, value: { count: 0, event: 7 } });
});

test("只接受本机绝对路径和独立普通文件，在创建目录前拒绝无效预算", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-file-"));
  const nested = join(dir.path, "nested");
  const file = join(nested, "stats.sqlite");
  assert.throws(() => readMetrics("relative.db", () => 0), /绝对路径/);
  for (const timeoutMs of [-1, 0.5, 2_147_483_648]) {
    assert.throws(() => writeMetrics({ file, timeoutMs }, () => assert.fail("无效预算不能进入回调")), /timeoutMs/);
  }
  assert.equal(existsSync(nested), false);
  assert.throws(() => writeMetrics({ file: dir.path, timeoutMs: 0 }, () => {}), /普通文件/);
  writeMetrics({ file, timeoutMs: 0 }, () => {});
  linkSync(file, join(nested, "alias"));
  assert.throws(() => readMetrics(file, () => 0), /普通文件/);
  assert.throws(() => writeMetrics({ file, timeoutMs: 0 }, () => {}), /普通文件/);
});

test("实际连接采用调用方的锁预算，正常写入和读回调结束后立即关闭", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "jr-metrics-lifetime-"));
  const file = join(dir.path, "stats.sqlite");
  let connection: DatabaseSync | undefined;
  const timeoutMs = 2_147_483_647;
  writeMetrics({ file, timeoutMs }, db => {
    connection = db;
    assert.equal(db.prepare("PRAGMA busy_timeout").get()?.timeout, timeoutMs);
  });
  assert.equal(connection?.isOpen, false);
  assert.deepEqual(readMetrics(file, db => {
    connection = db;
    return db.prepare("SELECT 1 AS value").get()?.value;
  }), { available: true, value: 1 });
  assert.equal(connection?.isOpen, false);

  const failure = new Error("读回调失败");
  assert.throws(() => readMetrics(file, db => {
    connection = db;
    throw failure;
  }), error => error === failure);
  assert.equal(connection?.isOpen, false);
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
