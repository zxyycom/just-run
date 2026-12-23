// node --expose-gc .../waiters.mjs [--before]；弱引用只用于观察，功能断言不依赖 GC 时机。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import { createScheduler } from "../../../src/scheduler.ts";

if (!global.gc) throw new Error("需要 node --expose-gc");
const before = process.argv.includes("--before");
const runtimeUrl = new URL("../../../src/runtime.ts", import.meta.url);
if (before) {
  const source = execFileSync("git", ["show", "c2a2400:src/runtime.ts"], {
    cwd: new URL("../../../", import.meta.url), encoding: "utf8",
  });
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      return url === runtimeUrl.href ? { ...loaded, source } : loaded;
    },
  });
}
const { createRuntime } = await import(runtimeUrl);
const started = Promise.withResolvers();
const gate = Promise.withResolvers();
const inputs = [], signals = [], reasons = [];
let starts = 0, released = false, lateRemovals = 0;
const scheduler = createScheduler({});
const runtime = createRuntime(new Map([["work", { version: "1", plugin: {
  key(id, { signal }) {
    if (id !== "peer") {
      signals.push(new WeakRef(signal));
      const remove = signal.removeEventListener;
      signal.removeEventListener = function (...args) {
        if (released) lateRemovals++;
        return remove.apply(this, args);
      };
    }
    return "one-work";
  },
  async default(id) {
    starts++;
    started.resolve();
    await gate.promise;
    return id;
  },
} }]]), [], scheduler);

async function cancel(id, join) {
  const controller = new AbortController();
  const reason = { id };
  inputs.push(new WeakRef(controller.signal));
  reasons.push(new WeakRef(reason));
  const job = runtime.call("work", id, controller.signal);
  if (join) await join();
  await setImmediate();
  assert.equal(Object.keys(runtime.snapshot()[0].positions).length, 2);
  controller.abort(reason);
  await assert.rejects(job, /取消/);
}

async function observe(stage) {
  for (let i = 0; i < 4; i++) {
    await setImmediate();
    global.gc();
  }
  const alive = list => list.filter(ref => ref.deref()).length;
  const graph = scheduler.snapshot().relations;
  console.log({ before, stage, starts, lateRemovals, graph: [graph.add.length, graph.needs.length],
    retained: { callers: alive(inputs), keySignals: alive(signals), reasons: alive(reasons) } });
}

let peer;
await cancel("owner", async () => {
  await started.promise;
  for (let i = 1; i <= 6; i++) {
    await cancel(i);
    assert.equal(Object.keys(runtime.snapshot()[0].positions).length, 1);
    if (i === 2 || i === 6) await observe(i + " followers cancelled; owner active");
  }
  peer = runtime.call("work", "peer", new AbortController().signal);
});
await observe("owner also cancelled; peer active");
released = true;
gate.resolve();
assert.equal(await peer, "owner");
await runtime.drain();
assert.equal(starts, 1);
assert.deepEqual(runtime.snapshot(), []);
assert.deepEqual(scheduler.snapshot().relations.add, []);
await observe("settled");
