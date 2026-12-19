// node workflows/native-idle.ts。只推进宿主时钟，监听、检查点和 Python 均为真实资源。
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLifecycle } from "../packages/runtime/lifecycle.ts";
import { pythonBinding, type PythonAction } from "../plugins/native-process/index.ts";
import { connect } from "../src/client.ts";
import { serve } from "../src/server.ts";

async function loopback() {
  await using port = createServer();
  port.listen(0, "127.0.0.1");
  await once(port, "listening");
  const address = port.address();
  assert(address && typeof address === "object");
  return "127.0.0.1:" + address.port;
}

let now = 0;
const timers = new Map<() => void, number>();
const clock = {
  now: () => now,
  schedule(at: number, wake: () => void) {
    timers.set(wake, at);
    return () => timers.delete(wake);
  },
};
function tick(ms: number) {
  now += ms;
  for (const [wake, at] of [...timers]) if (at <= now && timers.delete(wake)) wake();
}

await using lab = await mkdtempDisposable(join(tmpdir(), "jr native idle-"));
process.env.JR_HOME = join(lab.path, "home");
const config = join(lab.path, "service.json");
const idleTimeoutMs = 100;
await writeFile(config, JSON.stringify({
  listen: await loopback(), state: "jobs.json", autoStart: true, idleTimeoutMs,
}));
const dir = new URL("../plugins/native-process/", import.meta.url);
const { pythonAction } = await import(new URL("python.mjs", dir).href);
const probe: PythonAction = pythonAction({ kit: "test", entry: new URL("probe.py", dir) });
const app = createLifecycle({ tool: pythonBinding(probe, { version: "1", cwd: lab.path }) });
const service = await serve(config, { onDemand: true, clock });
const stopped = service.closed.then(() => app.close());

async function exerciseBorrow() {
  const giveBack = service.hold("borrow");
  try {
    const lease = await app.acquire("tool", { holder: "review" });
    try {
      const { value } = lease;
      const signal = AbortSignal.timeout(20_000);
      assert.equal(await value.action({ key: "before" }, { signal }), "before");
      const pid = value.pid;
      assert(pid && !value.busy);
      // 动作已结束，只剩借用。跨过原期限后仍应能使用同一个进程。
      tick(idleTimeoutMs + 1);
      const { health } = await connect({ config });
      assert.equal(health.instance, service.instance);
      assert.deepEqual(health.idle?.blockers, ["borrow"]);
      assert.equal(await value.action({ key: "after" }, { signal }), "after");
      assert.equal(value.pid, pid);
      return { value, pid };
    } finally {
      await lease.release();
    }
  } finally {
    giveBack();
  }
}

try {
  const { value, pid } = await exerciseBorrow();
  tick(idleTimeoutMs - 1);
  const { health } = await connect({ config });
  assert.equal(health.instance, service.instance);
  assert.deepEqual(health.idle?.blockers, []);
  assert.equal(health.idle?.idleMs, idleTimeoutMs - 1);
  assert(process.kill(pid, 0)); // 信号 0 只检查存活。
  tick(1);
  await Promise.race([
    stopped,
    delay(8_000, undefined, { ref: false }).then(() => assert.fail("等待宿主闲退和 Python 关闭超时")),
  ]);
  assert.equal(value.pid, undefined);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  console.log("借用跨过闲退阈值，归还后重新计时，宿主闲退后 Python 已退出", { idleTimeoutMs, pid });
} finally {
  // 仅作兜底，显式关闭不能促成上面的断言通过。
  await Promise.all([service.close(), app.close()]);
}
