import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "../../plugins/contracts/model.ts";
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

async function confirm(host: Host, finish: () => void) {
  await waitFor("resume:ticket-remote");
  assert.partialDeepStrictEqual(statuses(await host.query("original")), { must: "queued", watch: "queued" });
  assert.deepEqual(starts, ["remote", "resume:ticket-remote"]);
  finish();

  await waitFor("must", "watch");
  const done = await receipt(host, "original");
  assert.deepEqual(statuses(done), { source: "done", must: "done", watch: "done" });
  const source = done.items.find(item => item.id === "source");
  assert.equal(source && "result" in source && source.result, confirmed);
  assert.deepEqual(starts.slice(2).toSorted(), ["must", "watch"]);
}

test("根项受理未明，重启凭原票接续后放行两类后继", async t => {
  const { host, restart } = await prepareHost(t);
  const finish = await interrupt(host, { $job: { id: "remote" } });
  await confirm(await restart(), finish);
});

test("另一批同键续查成功，不重启也应交付原批结果并放行后继", async t => {
  const { host } = await prepareHost(t);
  const finish = await interrupt(host, { $keyed: { id: "remote", from: "same-key" } });
  await host.submit("retry", { run: { $keyed: { id: "retry", from: "same-key" } } });
  await confirm(host, finish);
  const [retry] = (await receipt(host, "retry")).items;
  assert.equal("result" in retry && retry.result, confirmed);
});
