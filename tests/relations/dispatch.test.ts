import assert from "node:assert/strict";
import { test } from "node:test";
import { executeBatch } from "../../packages/runtime/core/entrypoints.ts";
import type { Json, Registry } from "../../packages/runtime/core/model.ts";
import { expandRequest } from "../../plugins/dsl/request.ts";
import { failures, hold, reset, starts, waitFor } from "../support/trace.ts";
import { blocked, prepareHost, receipt, settled, statuses, tasks, type Host } from "./host.ts";
import * as job from "./job.ts";

const registry: Registry = new Map([["job", { version: "1", plugin: job }]]);
const pair = tasks("after", "before");
const valid = { tasks: pair, schedule: { relations: { after: { observes: ["before"] } } } };
const cycle = { after: { observes: ["before"] }, before: { dependsOn: ["after"] } };

test("展开拒绝未知项、自引用、重复前置和混合环", () => {
  const invalid: [Json, RegExp][] = [
    [{ after: { dependsOn: "before" } }, /dependsOn/],
    [{ missing: { dependsOn: ["before"] } }, /missing/],
    [{ after: { observes: ["absent"] } }, /absent/],
    [{ after: { dependsOn: ["after"] } }, /after/],
    [{ after: { observes: ["before", "before"] } }, /before/],
    [{ after: { dependsOn: ["before"], observes: ["before"] } }, /before/],
    [cycle, /relations/],
  ];
  for (const [relations, field] of invalid) {
    assert.throws(() => expandRequest({ tasks: pair, schedule: { relations } }, registry), field, JSON.stringify(relations));
  }
});

test("预览列出两类条件，本地执行拒绝带关系的请求", async () => {
  reset();
  const batch = { registry, request: expandRequest(valid, registry) };
  const rows = await executeBatch(batch, true);
  assert.deepEqual(Object.fromEntries(rows.map(({ id, dependsOn, observes }) => [id, { dependsOn, observes }])), {
    after: { dependsOn: [], observes: ["before"] },
    before: { dependsOn: [], observes: [] },
  });
  await assert.rejects(executeBatch(batch), /relations/);
  assert.deepEqual(starts, []);
});

test("接管拒绝混合环，不派发也不占用批号", async t => {
  const { host } = await prepareHost(t);
  await assert.rejects(host.submit("pair", { tasks: pair, schedule: { relations: cycle } }), { statusCode: 400 });
  assert.equal((await host.list(0, 1)).total, 0);
  assert.deepEqual(starts, []);
  await host.submit("pair", valid);
  await receipt(host, "pair");
  assert.deepEqual(starts, ["before", "after"]);
});

// 逆序声明。x-only 可在 load-y 结束前执行，record 可在 a2 结束前观察到 b1 已被阻断。
const relations = {
  audit: { observes: ["b1", "cleanup"] },
  b1: { dependsOn: ["load-x", "load-z"] },
  "load-z": { dependsOn: ["a1", "a2", "cleanup"] },
  cleanup: { dependsOn: ["load-y"], observes: ["a1", "a2"] },
  record: { observes: ["b1"] },
  a1: { dependsOn: ["load-x", "load-y"] },
  a2: { dependsOn: ["load-x", "load-y"] },
  "x-only": { dependsOn: ["load-x"] },
};
const ids = [...Object.keys(relations), "load-x", "load-y"];

async function switchModels(host: Host, kind: "original" | "rerun") {
  reset();
  const releaseY = hold("load-y");
  const finishA1 = hold("a1");
  const finishA2 = hold("a2");
  const finishCleanup = hold("cleanup");
  const failed = kind === "original";
  const batch = failed
    ? await host.submit("tasks", { tasks: tasks(...ids), schedule: { relations } })
    : await host.control("tasks", "rerun");
  if (failed) assert.equal(batch.id, "tasks");
  else assert.notEqual(batch.id, "tasks");

  // 从接管到最后的 audit 全程不查询、不控制宿主。
  await waitFor("load-y", "x-only");
  assert.deepEqual(starts.toSorted(), ["load-x", "load-y", "x-only"]);
  releaseY();
  await waitFor("a1", "a2");
  finishA1(failed ? "fail" : undefined);
  if (failed) await waitFor("record");
  assert(!starts.includes("cleanup"), "A2 仍运行，不能清理");
  finishA2();
  await waitFor("cleanup");
  assert(!starts.includes("load-z"), "清理尚未完成");
  assert(!starts.includes("audit"), "即使 b1 已阻断，观察者仍需等清理完成");
  finishCleanup();
  await waitFor("audit", "record");

  const view = await receipt(host, batch.id, settled);
  assert.equal(view.status, failed ? "failed" : "done");
  assert.deepEqual(failures, failed ? ["a1"] : [], "原批须命中指定故障，重跑应恢复成功");
  const ran = failed ? ids.filter(id => id !== "load-z" && id !== "b1") : ids;
  assert.deepEqual(starts.toSorted(), ran.toSorted(), "每个获准动作只执行一次");
  if (failed) {
    blocked(view, "load-z", "a1");
    blocked(view, "b1", "load-z");
  } else {
    assert(starts.indexOf("load-z") < starts.indexOf("b1"), "先换模再推理");
    assert(starts.indexOf("b1") < starts.indexOf("audit"), "观察者不能抢先执行");
  }
  const items = new Map(view.items.map(item => [item.id, item]));
  for (const id of ran) {
    const item = items.get(id);
    if (failed && id === "a1") assert.equal(item?.status, "failed");
    else {
      assert(item?.status === "done" && "result" in item, id);
      assert.deepEqual(item.result, { id }, id + " 应只收到声明的输入");
    }
  }
  return view;
}

test("无人查询时失败立即逐级阻断，清理等齐；整批重跑保留关系和原回执", async t => {
  const { host } = await prepareHost(t);
  const original = await switchModels(host, "original");
  await switchModels(host, "rerun");
  const saved = await host.query("tasks");
  assert.deepEqual(statuses(saved), statuses(original));
  blocked(saved, "load-z", "a1");
});

test("单项重跑：列出缺少的前置；只重跑无前置项时不带原关系", async t => {
  const { host } = await prepareHost(t);
  await host.submit("tasks", {
    tasks: tasks("prepare", "first", "second", "cleanup", "record"),
    schedule: { relations: {
      cleanup: { dependsOn: ["prepare"], observes: ["first", "second"] },
      record: { observes: ["first"] },
    } },
  });
  const original = await receipt(host, "tasks");
  reset();
  await assert.rejects(host.control("tasks", "rerun", "cleanup"), {
    statusCode: 409, message: /(?=.*prepare)(?=.*first)(?=.*second)/,
  });
  await assert.rejects(host.control("tasks", "rerun", "record"), { statusCode: 409, message: /first/ });
  const single = await host.control("tasks", "rerun", "prepare");
  assert.notEqual(single.id, "tasks");
  const view = await receipt(host, single.id);
  assert.deepEqual(view.items.map(i => i.id), ["prepare"]);
  assert.deepEqual(starts, ["prepare"]);
  assert.deepEqual(statuses(await host.query("tasks")), statuses(original));
});

test("按变体名预览并派发，失败后仍清理", async t => {
  const { host } = await prepareHost(t);
  // 关系引用变体名，故意让它和插件收到的 id 不同。
  const request = {
    run: { $job: {} },
    variants: { next: { id: "must" }, clean: { id: "watch" }, work: { id: "compute" }, init: { id: "prepare" } },
    schedule: { relations: {
      next: { dependsOn: ["work"] }, clean: { dependsOn: ["init"], observes: ["work"] },
    } },
  };
  const rows = await executeBatch({ registry, request: expandRequest(request, registry) }, true);
  const cleanup = rows.find(row => row.id === "clean");
  assert.deepEqual(cleanup?.dependsOn, ["init"]);
  assert.deepEqual(cleanup?.observes, ["work"]);
  const finish = hold("compute");
  await host.submit("variants", request);
  await waitFor("compute", "prepare");
  assert.deepEqual(starts.toSorted(), ["compute", "prepare"], "变体尚未结算，不能执行后继");
  finish("fail");
  await waitFor("watch");
  const view = await receipt(host, "variants", settled);
  assert.equal(view.status, "failed");
  assert.deepEqual(failures, ["compute"]);
  blocked(view, "next", "work");
  assert.deepEqual(statuses(view), { init: "done", work: "failed", clean: "done", next: "failed" });
  assert.deepEqual(starts.toSorted(), ["compute", "prepare", "watch"]);
});
