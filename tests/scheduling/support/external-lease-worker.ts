import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../../../plugins/just-run/service/client.ts";
import { object } from "../../../packages/runtime/core/model.ts";

const [config, id, input] = process.argv.slice(2);
assert(config && id && input);
const client = await connect({ config });
const owner = "worker-" + id;
async function lease(op: "acquire" | "query" | "cancel" | "release") {
  const result = await client.manage("lease", { id, owner, op, ...(op === "acquire" && { uses: { gpu: 1 } }) });
  assert(object(result) && result.id === id && result.owner === owner);
  assert(typeof result.status === "string");
  return result.status;
}

// 首位持有者等另一方在其业务期间确认排队；屏障不负责给第二位放行。
const signal = AbortSignal.timeout(5000);
const pause = () => delay(10, undefined, { signal });
const pid = process.pid;
let initial: string, result: string;
let granted = false;
try {
  initial = await lease("acquire");
  if (initial === "queued") {
    while (!existsSync("business")) await pause();
    assert.equal(await lease("query"), "queued");
    writeFileSync("queued", id, { flag: "wx" });
    let status: string;
    do {
      await pause();
      status = await lease("query");
    } while (status === "queued");
    assert.equal(status, "granted");
  } else {
    assert.equal(initial, "granted");
  }
  granted = true;
  appendFileSync("business", "start " + pid + "\n");
  if (initial === "granted") while (!existsSync("queued")) await pause();
  result = Array.from(input).reverse().join("");
  appendFileSync("business", "end " + pid + "\n");
} finally {
  // 排队期间失败也要撤销；若撤销前已获配，按原号归还。
  if (granted || await lease("cancel") === "granted") assert.equal(await lease("release"), "released");
}
console.log(JSON.stringify({ id, pid, initial, result }));
