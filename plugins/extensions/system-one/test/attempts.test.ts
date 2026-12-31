import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { object, type Json } from "../../../contracts/model.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { loadActions } from "../../../local/requests.ts";
import { examples } from "../src/discovery.ts";
import taggedSchema from "./attempt-05adf08.schema.json" with { type: "json" };
import { offline } from "./offline.ts";

const consumer = join(import.meta.dirname, "../examples/offline/jr.yaml");
const answers = { arrived: { type: "boolean", probability: 1 } };
const legacy = readFileSync(new URL("./sql/legacy-requests.sql", import.meta.url), "utf8");
const sampleBytes = Buffer.byteLength(examples.boolean.input) + Buffer.byteLength(examples.boolean.questions.arrived.boolean);

for (const target of ["SQLite", "onAttempt"]) {
  test(target + "：同题倒序完成，丢回执后按事前号码查回；重号不合并", async t => {
    const { dir } = await offline(t);
    const database = join(dir, "metrics.sqlite");
    const { registry } = await loadActions(consumer);
    const events: Json[] = [];
    registry.set("observe", { version: "local", plugin: { default: event => {
      events.push(event);
      return null;
    } } });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const send = t.mock.fn(async () => ({ answers, usage: { inputTokens: 2 } }));
    send.mock.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { answers, usage: { inputTokens: 1 } };
    });
    registry.set("send", { version: "local", plugin: { default: send } });
    const runtime = createRuntime(registry);
    const run = (batch: string, attemptId: string) => runtime.run(expand({
      run: { "$system-one": {
        ...examples.boolean, attemptId, details: true,
        ...(target === "onAttempt" && { onAttempt: { $observe: {} } }),
      } },
    }, registry), batch);

    function tokens(id: string) {
      if (target === "onAttempt") {
        return events.flatMap(event => object(event) && event.attemptId === id && object(event.usage)
          ? [event.usage.inputTokens] : []);
      }
      using db = new DatabaseSync(database, { readOnly: true });
      return db.prepare("SELECT input_tokens FROM system_one_requests WHERE attempt_id = ? ORDER BY rowid")
        .all(id).map(row => row.input_tokens);
    }

    const a = randomUUID(), b = randomUUID();
    const discarded = run("first", a).then(() => {});
    try {
      await Promise.race([started.promise, discarded.then(() => assert.fail("首笔没有等待通道"))]);
      const [second] = await run("second", b);
      assert.partialDeepStrictEqual(second.result, { attemptId: b, usage: { inputTokens: 2 } });
      assert.deepEqual(tokens(a), []);
    } finally {
      release.resolve();
      await discarded;
    }
    assert.deepEqual(tokens(a), [1]);
    assert.deepEqual(tokens(b), [2]);
    const [duplicate] = await run("duplicate", a);
    assert.partialDeepStrictEqual(duplicate.result, { attemptId: a, usage: { inputTokens: 2 } });
    assert.deepEqual(tokens(a), [1, 2]);
    assert.equal(send.mock.callCount(), 3);
    assert.equal(existsSync(database), target === "SQLite");
    assert.equal(events.length, target === "onAttempt" ? 3 : 0);
  });
}

test("两代严格回调接受各自的普通事件；拒收尝试号或详细计量只提示，不换目标、不补发", async t => {
  const { dir } = await offline(t);
  const { registry } = await loadActions(consumer);
  // 冻结 05adf08 的契约；其前一版只少了 attemptId，不随当前 Schema 扩展。
  const { attemptId: _id, ...properties } = taggedSchema.properties;
  const observe = t.mock.fn(() => null);
  const send = t.mock.fn(() => ({ answers }));
  registry.set("old", { version: "local", schema: { ...taggedSchema, properties }, plugin: { default: observe } });
  registry.set("tagged", { version: "local", schema: taggedSchema, plugin: { default: observe } });
  registry.set("send", { version: "local", plugin: { default: send } });
  const warn = t.mock.method(console, "error", () => {});
  const runtime = createRuntime(registry);
  async function run(batch: string, callback: string, extra: { attemptId?: string; details?: boolean }) {
    const request = { ...examples.boolean, ...extra, onAttempt: { [callback]: {} } };
    const [row] = await runtime.run(expand({ run: { "$system-one": request } }, registry), batch);
    assert.partialDeepStrictEqual(row.result, { answers });
    if (extra.details && extra.attemptId) assert.partialDeepStrictEqual(row.result, { attemptId: extra.attemptId });
    else assert.ok(object(row.result) && !Object.hasOwn(row.result, "attemptId"));
  }
  await run("plain", "$old", {});
  await run("tagged", "$tagged", { attemptId: randomUUID() });
  assert.equal(observe.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 0);

  await run("unknown-id", "$old", { attemptId: randomUUID() });
  await run("unknown-size", "$old", { details: true });
  await run("unknown-size-tagged", "$tagged", { attemptId: randomUUID(), details: true });
  assert.equal(observe.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 3);
  assert.equal(send.mock.callCount(), 5);
  assert.equal(existsSync(join(dir, "metrics.sqlite")), false);
});

test("两个独立写入者首次追加旧库，保留旧行且旧列清单仍能写入", async t => {
  const { dir } = await offline(t);
  using db = new DatabaseSync(join(dir, "metrics.sqlite"));
  db.exec(legacy);
  const before = db.prepare("SELECT * FROM system_one_requests").get();
  const ids = [randomUUID(), randomUUID()];
  const writers = ids.map(workerData => new Worker(new URL("./append-attempt.ts", import.meta.url), { workerData }));
  t.after(async () => { await Promise.all(writers.map(writer => writer.terminate())); });
  await Promise.all(writers.map(writer => once(writer, "message")));
  const exits = writers.map(writer => once(writer, "exit"));
  for (const writer of writers) writer.postMessage("write");
  assert.deepEqual(await Promise.all(exits), [[0], [0]]);
  db.exec(legacy);
  const rows = db.prepare("SELECT * FROM system_one_requests ORDER BY rowid").all();
  assert.equal(rows.length, 4);
  const unmeasured = { attempt_id: null, text_bytes: null, attachment_bytes: null };
  assert.deepEqual({ ...rows[0] }, { ...before, ...unmeasured });
  assert.deepEqual(rows.slice(1, 3).map(row => row.attempt_id).sort(), ids.sort());
  for (const row of rows.slice(1, 3)) {
    assert.partialDeepStrictEqual({ ...row }, { text_bytes: sampleBytes, attachment_bytes: 0 });
  }
  assert.partialDeepStrictEqual({ ...rows[3] }, unmeasured);
  assert.equal(new Set(rows.map(row => row.request_id)).size, 4);
});

test("仅有尝试号的中间库：追加失败时补列一同回滚，下一笔保留旧号和缺测值", async t => {
  const { dir } = await offline(t);
  using db = new DatabaseSync(join(dir, "metrics.sqlite"));
  db.exec(legacy);
  const old = randomUUID();
  db.exec("ALTER TABLE system_one_requests ADD COLUMN attempt_id TEXT");
  db.prepare("UPDATE system_one_requests SET attempt_id = ?").run(old);
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON system_one_requests BEGIN SELECT raise(ABORT, 'stop'); END");
  const { registry } = await loadActions(consumer);
  const send = t.mock.fn(() => ({ answers }));
  registry.set("send", { version: "local", plugin: { default: send } });
  const runtime = createRuntime(registry);
  const run = (attemptId: string) => runtime.run(expand({
    run: { "$system-one": { ...examples.boolean, details: true, attemptId } },
  }, registry), attemptId);
  const warn = t.mock.method(console, "error", () => {});
  assert.partialDeepStrictEqual((await run(randomUUID()))[0].result, { answers });
  assert.equal(warn.mock.callCount(), 1);
  assert.throws(() => db.prepare("SELECT text_bytes FROM system_one_requests"), /no such column/);
  db.exec("DROP TRIGGER stop");
  const next = randomUUID();
  await run(next);
  const rows = db.prepare("SELECT attempt_id, text_bytes, attachment_bytes FROM system_one_requests ORDER BY rowid").all();
  assert.deepEqual(rows.map(row => [row.attempt_id, row.text_bytes, row.attachment_bytes]), [
    [old, null, null], [next, sampleBytes, 0],
  ]);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 1);
});
