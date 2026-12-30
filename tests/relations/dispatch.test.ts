import assert from "node:assert/strict";
import { test } from "node:test";
import { executeBatch } from "../../plugins/execution/index.ts";
import type { Json, Registry } from "../../plugins/contracts/model.ts";
import { expandRequest } from "../../plugins/dsl/request.ts";
import { failures, hold, reset, starts, waitFor } from "../support/trace.ts";
import { blocked, prepareHost, receipt, settled, statuses, tasks } from "./host.ts";
import * as job from "./job.ts";

const registry: Registry = new Map([["job", { version: "1", plugin: job }]]);
const pair = tasks("after", "before");

test("展开拒绝未知项、两类条件间的冲突和混合环", () => {
  const invalid: [Json, RegExp][] = [
    [{ missing: { dependsOn: ["before"] } }, /missing/],
    [{ after: { observes: ["absent"] } }, /absent/],
    [{ after: { dependsOn: ["before"], observes: ["before"] } }, /before/],
    [{ after: { observes: ["before"] }, before: { dependsOn: ["after"] } }, /relations/],
  ];
  for (const [relations, field] of invalid) {
    assert.throws(() => expandRequest({ tasks: pair, schedule: { relations } }, registry), field, JSON.stringify(relations));
  }
});

test("预览按变体名列出两类条件，本地执行拒绝带关系的请求", async () => {
  reset();
  const request = expandRequest({
    run: { $job: {} },
    variants: { clean: { id: "watch" }, work: { id: "compute" }, init: { id: "prepare" } },
    schedule: { relations: { clean: { dependsOn: ["init"], observes: ["work"] } } },
  }, registry);
  const batch = { registry, request };
  const rows = await executeBatch(batch, true);
  assert.deepEqual(Object.fromEntries(rows.map(({ id, dependsOn, observes }) => [id, { dependsOn, observes }])), {
    clean: { dependsOn: ["init"], observes: ["work"] },
    work: { dependsOn: [], observes: [] },
    init: { dependsOn: [], observes: [] },
  });
  await assert.rejects(executeBatch(batch), /relations/);
  assert.deepEqual(starts, []);
});

test("无人查询时失败立即逐级阻断，清理等齐；整批重跑保留关系和原回执", async t => {
  const { host } = await prepareHost(t);
  const fail = hold("a1"), finish = hold("a2");
  await host.submit("tasks", {
    tasks: tasks("record", "b1", "load-z", "cleanup", "a2", "a1"),
    schedule: { relations: {
      record: { observes: ["b1"] },
      b1: { dependsOn: ["load-z"] },
      "load-z": { dependsOn: ["a2", "a1"], observes: ["cleanup"] },
      cleanup: { observes: ["a1", "a2"] },
    } },
  });

  // 保持 a2 运行：record 能观察到逐级阻断，cleanup 却还不能启动。
  await waitFor("a1", "a2");
  assert.deepEqual(starts.toSorted(), ["a1", "a2"]);
  fail("fail");
  await waitFor("record");
  assert.deepEqual(starts.toSorted(), ["a1", "a2", "record"]);
  finish();
  await waitFor("cleanup");
  const original = await receipt(host, "tasks", settled);
  assert.deepEqual(failures, ["a1"]);
  assert.deepEqual(starts.toSorted(), ["a1", "a2", "cleanup", "record"]);
  assert.equal(original.status, "failed");
  blocked(original, "load-z", "a1");
  blocked(original, "b1", "load-z");
  assert.deepEqual(statuses(original), {
    a1: "failed", a2: "done", cleanup: "done", "load-z": "failed", b1: "failed", record: "done",
  });

  reset();
  const finishCleanup = hold("cleanup");
  const rerun = await host.control("tasks", "rerun");
  assert.notEqual(rerun.id, "tasks");
  await waitFor("cleanup");
  assert.deepEqual(starts.slice(0, 2).toSorted(), ["a1", "a2"]);
  assert.deepEqual(starts.slice(2), ["cleanup"]);
  finishCleanup();
  await waitFor("record");
  await receipt(host, rerun.id);
  assert.deepEqual(starts.slice(3), ["load-z", "b1", "record"]);
  assert.deepEqual(statuses(await host.query("tasks")), statuses(original));
});

test("单项重跑不能跳过已成功的观察前置，重跑前置不带后继", async t => {
  const { host } = await prepareHost(t);
  await host.submit("pair", { tasks: pair, schedule: { relations: { after: { observes: ["before"] } } } });
  await receipt(host, "pair");
  reset();
  await assert.rejects(host.control("pair", "rerun", "after"), { statusCode: 409, message: /before/ });
  const single = await host.control("pair", "rerun", "before");
  const view = await receipt(host, single.id);
  assert.deepEqual(view.items.map(item => item.id), ["before"]);
  assert.deepEqual(starts, ["before"]);
});
