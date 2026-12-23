import assert from "node:assert/strict";
import { contention } from "../tests/scheduling/contention.ts";

for (const count of [64, 256]) {
  const retry = await contention(count, false);
  const queued = await contention(count, true);
  assert(retry.attempts >= count * 2, "每项都须经历首次不足和至少一次重试");
  assert.equal(queued.attempts, count);
  console.log({ retry, queued });
}
