// external-lease.ts 启动的独立执行方。仅向 JR 发送额度操作，结果由本进程交回。
import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../src/client.ts";
import { object } from "../src/model.ts";

const [config, id, input] = process.argv.slice(2);
assert(config && id && input);
const client = await connect({ config });
const owner = "worker-" + id;
async function lease(op: "acquire" | "query" | "release") {
  const result = await client.manage("lease", { id, owner, op, ...(op === "acquire" && { uses: { gpu: 1 } }) });
  assert(object(result) && result.id === id && result.owner === owner);
  return result.status;
}

// 首位持有者等另一方在其业务期间确认排队；屏障不负责给第二位放行。
const signal = AbortSignal.timeout(5000);
const pause = () => delay(10, undefined, { signal });
const initial = await lease("acquire");
if (initial === "queued") {
  while (!existsSync("business")) await pause();
  assert.equal(await lease("query"), "queued");
  writeFileSync("queued", id, { flag: "wx" });
  let status;
  do {
    await pause();
    status = await lease("query");
  } while (status === "queued");
  assert.equal(status, "granted");
} else {
  assert.equal(initial, "granted");
}

const pid = process.pid;
let result;
try {
  appendFileSync("business", "start " + pid + "\n");
  if (initial === "granted") while (!existsSync("queued")) await pause();
  result = Array.from(input).reverse().join("");
  appendFileSync("business", "end " + pid + "\n");
} finally {
  assert.equal(await lease("release"), "released");
}
console.log(JSON.stringify({ id, pid, initial, result }));
