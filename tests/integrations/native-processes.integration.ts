// node tests/integrations/native-processes.integration.ts
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createLifecycle } from "../../packages/runtime/lifecycle.ts";
import { createResources } from "../../packages/runtime/runtime.ts";
import { pythonBinding, type PythonAction } from "../../plugins/native-process/index.ts";

const dir = new URL("../../plugins/native-process/", import.meta.url);
const { pythonAction } = await import(new URL("python.mjs", dir).href);
const probe: PythonAction = pythonAction({ kit: "test", entry: new URL("probe.py", dir) });
const folder = () => mkdtempDisposable(join(tmpdir(), "jr native tests-"));
const user = { holder: "left" };
const timeout = { timeout: 20_000 };

async function entered(cwd: string, action: Promise<unknown>) {
  // 等待文件屏障时也要接住启动失败；否则先冒出未处理的拒绝，再等到轮询超时。
  const finished = new AbortController();
  void action.then(() => finished.abort(new Error("放行前已收到结果")), error => finished.abort(error));
  const deadline = AbortSignal.timeout(8_000);
  while (true) {
    finished.signal.throwIfAborted();
    try {
      if ((await readFile(join(cwd, "seen"), "utf8")).trim()) return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    await pause(10, undefined, { signal: deadline });
  }
}

await test("撤销排队与在途各一项；其他输入按序交付，跨分片的 Unicode 结果不串单", timeout, async () => {
  await using tmp = await folder();
  const cwd = tmp.path;
  const value = pythonBinding(probe, { version: "1", cwd }).create();
  const first = new AbortController(), second = new AbortController();
  try {
    const active = value.action({ key: "first", wait: true }, { signal: first.signal });
    await entered(cwd, active);
    const original = value.pid;
    assert(original);
    const skipped = assert.rejects(value.action({ key: "second" }, { signal: second.signal }), { name: "AbortError" });
    const mark = "三\n🌍".repeat(32_768);
    const remaining = Promise.all([value.action({ key: mark }), value.action({ key: "fourth" })]);
    second.abort();
    await skipped;
    assert.equal(value.pid, original, "只撤销排队项不能打断在途进程");
    first.abort();
    await assert.rejects(active, { name: "AbortError" });
    await writeFile(join(cwd, "release"), "");
    assert.deepEqual(await remaining, [mark, "fourth"]);
    assert(value.pid && value.pid !== original, "在途撤销后由新进程接手");
    assert.equal(value.busy, false);
    await assert.rejects(value.action({ key: "x".repeat(4 * 1024 * 1024) }), { delivery: "not-sent" });
    assert.equal(await readFile(join(cwd, "seen"), "utf8").then(s => s.replaceAll("\r\n", "\n")),
      "first\n" + mark + "\nfourth\n");
  } finally {
    first.abort();
    second.abort();
    await value.close();
  }
});

await test("异常退出：未发与结果不明分开，不补发；错号应丢弃进程，后续显式调用可重建", timeout, async () => {
  await using tmp = await folder();
  const cwd = tmp.path;
  const session = pythonBinding(probe, { version: "1", cwd }).create();
  try {
    const { action } = session;
    await Promise.all([
      assert.rejects(action({ key: "A", crash: true }), { delivery: "unknown", exitCode: 37, stderr: /worker lost/ }),
      assert.rejects(action({ key: "B" }), { delivery: "not-sent", stderr: "" }),
    ]);
    await assert.rejects(action({ key: "C", wrong: true }), { delivery: "unknown" });
    assert.equal(await action({ key: "D" }), "D");
    assert.deepEqual((await readFile(join(cwd, "seen"), "utf8")).trim().split(/\r?\n/), ["A", "C", "D"]);
  } finally {
    await session.close();
  }
});

await test("会话关闭拒绝新调用，已开始取数的动作仍能交付", timeout, async () => {
  await using tmp = await folder();
  const cwd = tmp.path;
  const source = Promise.withResolvers<string>();
  const tool: PythonAction = pythonAction({
    kit: "test", entry: new URL("probe.py", dir),
    wrap: (send: ReturnType<PythonAction["bindPython"]>) => async () => send({ key: await source.promise }),
  });
  const session = pythonBinding(tool, { version: "1", cwd }).create();
  const pending = session.action({});
  const fetching = session.busy;
  const closing = session.close();
  const denied = assert.rejects(session.action({}), { delivery: "not-sent" });
  const first = Promise.race([pending, closing]);
  source.resolve("delivered");
  const [result] = await Promise.all([first, pending, closing, denied]);
  assert(fetching);
  assert.equal(result, "delivered", "取数期间不能提前完成关闭");
  assert.equal(session.pid, undefined);
});

await test("同一绑定共票，切版、换解释器与跨环境隔离；关闭等在途结果后还票", timeout, async () => {
  await using tmp = await folder();
  const cwd = tmp.path;
  const resources = createResources({ slots: 1 });
  const tool = pythonBinding(probe, { version: "1", cwd });
  const app = createLifecycle({
    tool: pythonBinding(probe, { version: "1", cwd, uses: { slots: 1 } }),
    next: pythonBinding(probe, { version: "2", cwd }),
    missing: pythonBinding(probe, { version: "1", python: join(cwd, "missing"), cwd }),
  }, { resources });
  const other = createLifecycle({ tool });
  const stop = new AbortController();
  try {
    const left = await app.acquire("tool", user);
    const right = await app.acquire("tool", { holder: "right" });
    const { value } = right;
    const active = value.action({ key: "active", wait: true }, { signal: stop.signal });
    await entered(cwd, active);
    await left.release();
    assert.equal(value.busy, true);
    assert.equal(left.value.pid, value.pid);
    const { value: next } = await app.acquire("next", user);
    const { value: peer } = await other.acquire("tool", user);
    const { value: missing } = await app.acquire("missing", user);
    await assert.rejects(missing.action({ key: "never" }), { delivery: "not-sent" });
    assert.deepEqual(await Promise.all([next.action({ key: "next" }), peer.action({ key: "peer" })]), ["next", "peer"]);
    assert(value.pid && next.pid && peer.pid);
    assert.equal(new Set([value.pid, next.pid, peer.pid]).size, 3);
    await other.close();
    assert.equal(peer.pid, undefined);
    const closing = app.close();
    await right.release();
    assert.equal(resources.usage().slots, 1);
    assert(value.pid);
    await writeFile(join(cwd, "release"), "");
    assert.equal(await active, "active");
    await closing;
    assert.equal(resources.usage().slots, 0);
    assert.equal(value.pid, undefined);
    assert.equal(next.pid, undefined);
    await assert.rejects(value.action({ key: "after" }), { delivery: "not-sent" });
  } finally {
    stop.abort();
    await Promise.all([other.close(), app.close()]);
  }
});
