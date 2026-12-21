// 读者仅通过父进程取副本。修改本地值后再次查询应得到完整数据。
import assert from "node:assert/strict";
import { once } from "node:events";

const signal = AbortSignal.timeout(6000);
for (let i = 0; i < Number(process.argv[2]); i++) {
  const reply = once(process, "message", { signal });
  process.send("read");
  const [snapshot] = await reply;
  assert.equal(typeof snapshot.object, "string");
  assert.ok(Number.isInteger(snapshot.revision));
  assert.ok(snapshot.value.atMs > 0 && snapshot.value.freeBytes >= 0);
  snapshot.value.atMs = 0;
}
process.disconnect();
