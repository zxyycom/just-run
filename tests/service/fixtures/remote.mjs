import assert from "node:assert/strict";
import { openRemote } from "@just-run/remote";

const connect = process.argv[2];
await assert.rejects(openRemote({ connect, start: true }), /connect/);
const raw = await openRemote({ connect });
const queued = await raw.submit("data", {
  defs: { label: { $file: "data" } },
  run: { $count: { literal: { $ref: "#/defs/label" } } }, schedule: { limits: { cpu: 1 } },
});
assert.equal(queued.status, "queued");
assert.equal((await raw.wait(queued)).items[0].result, 5);
await assert.rejects(raw.query("missing"), { statusCode: 200, message: /回执不完整/ });

// 调度字段也是文档内引用的目标。只检查展开后的任务，不解释调度策略。
const src = { $ref: "#/schedule/limits/cpu" };
await raw.submit("ref", { run: { $show: { label: { $file: "data" }, src } }, schedule: { limits: { cpu: 1 } } });
// 唯一的来源键放在调度字段里，漏查该分支也会导致误发。
await assert.rejects(raw.submit("local", { run: { $show: { src } }, schedule: { limits: { cpu: { $file: "sample" } } } }),
  { id: "local", submission: "rejected", message: /src.*授权/ });
for (const id of ["eagle", "library"]) {
  const request = { run: { $count: { from: { ["$" + id]: "one" } } } };
  await assert.rejects(raw.submit(id, request), { id, submission: "rejected", message: /from.*授权/ });
}
