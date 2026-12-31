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
import attemptSchema from "../resources/schemas/attempt.schema.json" with { type: "json" };
import { examples } from "../src/discovery.ts";
import { offline } from "./offline.ts";

const consumer = join(import.meta.dirname, "../examples/offline/jr.yaml");
const answers = { arrived: { type: "boolean", probability: 1 } };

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

test("旧严格回调仍接受无号事件；拒收新字段只提示，不换目标、不补发", async t => {
  const { dir } = await offline(t);
  const { registry } = await loadActions(consumer);
  const { attemptId: _id, ...properties } = attemptSchema.properties;
  const observe = t.mock.fn(() => null);
  const send = t.mock.fn(() => ({ answers }));
  registry.set("observe", { version: "local", schema: { ...attemptSchema, properties }, plugin: { default: observe } });
  registry.set("send", { version: "local", plugin: { default: send } });
  const warn = t.mock.method(console, "error", () => {});
  const runtime = createRuntime(registry);
  const request = { ...examples.boolean, details: true, onAttempt: { $observe: {} } };
  const [plain] = await runtime.run(expand({ run: { "$system-one": request } }, registry), "plain");
  assert.ok(object(plain.result) && !Object.hasOwn(plain.result, "attemptId"));
  assert.equal(observe.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 0);

  const attemptId = randomUUID();
  const [tagged] = await runtime.run(expand({ run: { "$system-one": { ...request, attemptId } } }, registry), "tagged");
  assert.partialDeepStrictEqual(tagged.result, { answers, attemptId });
  assert.equal(observe.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(existsSync(join(dir, "metrics.sqlite")), false);
});

test("两个独立写入者首次追加旧库，保留旧行且旧列清单仍能写入", async t => {
  const { dir } = await offline(t);
  const legacy = readFileSync(new URL("./sql/legacy-requests.sql", import.meta.url), "utf8");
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
  assert.partialDeepStrictEqual({ ...rows[0] }, { ...before, attempt_id: null });
  assert.deepEqual(rows.slice(1, 3).map(row => row.attempt_id).sort(), ids.sort());
  assert.equal(rows[3].attempt_id, null);
  assert.equal(new Set(rows.map(row => row.request_id)).size, 4);
});
