import assert from "node:assert/strict";
import { test } from "node:test";
import { starts } from "../support/trace.ts";
import { inspect, prepareHost, receipt, tasks } from "./host.ts";

test("重开后同键原票归还，另一批的后继按新队序获配，不能重复启动共享项", async t => {
  let { host, restart } = await prepareHost(t);
  await host.manage("set-limit", { name: "cpu", value: 1 });
  await host.manage("pause-limit", { name: "cpu" });
  const shared = (id: string) => ({ id, run: { $shared: { id, from: "same" } } });
  await host.submit("owner", { tasks: [shared("shared-owner")] });
  await host.submit("G", {
    tasks: [shared("gate"), ...tasks("one", "two")],
    schedule: { relations: { two: { dependsOn: ["gate"] } } },
  });
  // one 已可排队，two 尚在等 gate；以归还后谁先进入插件为准。
  const { queue } = await inspect(host);
  const find = (id: string) => queue.entries.find(row => row.ref?.batchId === "G" && row.ref.id === id)?.ref;
  const target = find("two"), before = find("one");
  assert(target && before);
  await host.manage("reorder", { revision: queue.revision, move: [{ target, before }] });
  host = await restart();
  await host.manage("resume-limit", { name: "cpu" });
  const sharedResult = await receipt(host, "G");
  assert.partialDeepStrictEqual(sharedResult.items.find(row => row.id === "gate"), { result: { id: "shared-owner" } });
  assert.partialDeepStrictEqual(await receipt(host, "owner"), { items: [{ result: { id: "shared-owner" } }] });
  assert.deepEqual(starts, ["shared-owner", "two", "one"]);
});
