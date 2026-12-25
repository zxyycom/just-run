import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "../../packages/runtime/core/model.ts";
import { hold, signal, starts, waitFor } from "../support/trace.ts";
import { fanout, prepareHost, receipt, statuses, tasks, type Host } from "./host.ts";

test("结算和派发之间重启，无轮询继续且不重发前置", async t => {
  const { host, restart } = await prepareHost(t);
  // 第一个结算已保存、后继还未派发。通知回调内立即关停，把关闭结果传回测试体。
  const unsubscribe = host.subscribe(({ kind }) => {
    if (kind === "settle") signal("closed").resolve(host.close());
  });
  try {
    await host.submit("between", {
      tasks: tasks("after", "before"),
      schedule: { relations: { after: { dependsOn: ["before"] } } },
    });
    await waitFor("closed");
  } finally {
    unsubscribe();
  }
  assert.deepEqual(starts, ["before"]);
  const restored = await restart();
  await waitFor("after");
  await receipt(restored, "between");
  assert.deepEqual(starts, ["before", "after"]);
});

async function interrupt(host: Host, run: Json) {
  const finish = hold("resume:ticket-remote");
  await host.submit("original", fanout("source", run));
  const pending = await receipt(host, "original", v => v.status === "unconfirmed");
  assert.deepEqual(statuses(pending), { source: "unconfirmed", must: "queued", watch: "queued" });
  assert.deepEqual(starts, ["remote"]);
  return finish;
}

const confirmed = "confirmed:ticket-remote";

async function confirm(host: Host, finish: () => void, parent?: { id: string; from: Json }) {
  await waitFor("resume:ticket-remote");
  const waiting = statuses(await host.query("original"));
  assert(["running", "unconfirmed", "queued"].includes(waiting.source));
  assert.equal(waiting.must, "queued");
  assert.equal(waiting.watch, "queued");
  assert.deepEqual(starts, ["remote", "resume:ticket-remote"]);
  finish();

  await waitFor("must", "watch");
  const done = await receipt(host, "original");
  assert.deepEqual(statuses(done), { source: "done", must: "done", watch: "done" });
  const source = done.items.find(item => item.id === "source");
  assert.deepEqual(source && "result" in source && source.result, parent ?? confirmed);
  const expected = parent ? ["remote", "resume:ticket-remote", "parent"] : ["remote", "resume:ticket-remote"];
  assert.deepEqual(starts.slice(0, -2), expected);
  assert.deepEqual(starts.slice(-2).toSorted(), ["must", "watch"]);
}

test("根项受理未明，重启凭原票接续后放行两类后继", async t => {
  const { host, restart } = await prepareHost(t);
  const finish = await interrupt(host, { $job: { id: "remote" } });
  await confirm(await restart(), finish);
});

test("求键的只读子项未确认，重启续查成功后才执行父项和后继", async t => {
  const { host, restart } = await prepareHost(t);
  // 只读子项没有共享键，重启只能靠原位置接续。
  const parent = { id: "parent", from: { $read: { id: "remote" } } };
  const finish = await interrupt(host, { $keyed: structuredClone(parent) });
  await confirm(await restart(), finish, parent);
});

test("另一批同键续查成功，不重启也应交付原批结果并放行后继", async t => {
  const { host } = await prepareHost(t);
  const finish = await interrupt(host, { $keyed: { id: "remote", from: "same-key" } });
  await host.submit("retry", { run: { $keyed: { id: "retry", from: "same-key" } } });
  await confirm(host, finish);
  const [retry] = (await receipt(host, "retry")).items;
  assert.equal("result" in retry && retry.result, confirmed);
});
