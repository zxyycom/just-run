// 仅作开发期诊断；GC 观察不是跨引擎的验收断言。分别用 node --expose-gc 运行，旧实现加 --before。
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";

if (!global.gc) throw new Error("需要 node --expose-gc");
const root = resolve(import.meta.dirname, "../../..");
const before = process.argv.includes("--before");
const hostUrl = pathToFileURL(join(root, "src/host.ts")).href;
let refs;
globalThis.observeRecovery = saved => {
  if (!saved) return;
  const tables = { batches: saved.batches, controls: saved.controls, calls: saved.calls, scheduler: saved.scheduler };
  refs = Object.entries(tables).map(([name, table]) => [name, new WeakRef(table)]);
  for (const batch of saved.batches) refs.push([batch.id, new WeakRef(batch.items[0])]);
};

// 只在读取恢复结果时取弱引用；对照仅改变启动回调捕获的变量，使用同一个真实存储实现。
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (url !== hostUrl) return loaded;
    let source = loaded.source.toString();
    const observe = "const saved = snapshot(initial);";
    const current = 'publish(recovering ? "recover" : "init")';
    assert(source.includes(observe) && source.includes(current));
    source = source.replace(observe, observe + " globalThis.observeRecovery(saved);");
    if (before) source = source.replace(current, 'publish(saved ? "recover" : "init")');
    return { ...loaded, source };
  },
});

await using dir = await mkdtempDisposable(join(root, ".tmp-jr-retention-"));
process.env.JR_HOME = join(dir.path, "home");
const { openHost } = await import(hostUrl);
const { receipt } = await import(pathToFileURL(join(root, "tests/relations/host.ts")));
const config = {
  configPath: join(dir.path, "host.json"), state: join(dir.path, "state"), log: join(dir.path, "events"),
  config: { init: { plugins: { job: { module: join(root, "tests/relations/job.ts") } } } },
};
const ids = ["first", "second", "stopped"];
async function seed() {
  const host = await openHost(config);
  try {
    for (const id of ids.slice(0, 2)) {
      await host.submit(id, { run: { $job: { id } } });
      assert.deepEqual((await receipt(host, id)).items[0].result, { id });
    }
    const held = await host.submitHeld("stopped", { run: { $job: { id: "held" } } });
    const stopped = await host.controlExecutions({ id: "stop-one", op: "stop", executionIds: [held.items[0].executionId] });
    assert.equal(stopped.items[0].status, "cancelled");
  } finally {
    await host.close();
  }
}
await seed();
let host = await openHost(config);
async function retained() {
  for (let n = 0; n < 4; n++) {
    await setImmediate();
    global.gc();
  }
  return refs.filter(([, ref]) => ref.deref()).map(([name]) => name);
}
try {
  assert.equal((await host.queryControl("stop-one")).items[0].status, "cancelled");
  for (const id of ids) assert.equal((await host.control(id, "cleanup")).removed, true);
  await assert.rejects(host.queryControl("stop-one"), { statusCode: 404 });
  console.log({ before, retainedAfterCleanup: await retained() });
  assert.equal((await host.list(0, 3)).total, 0);
} finally {
  await host.close();
  host = undefined;
}
const { data } = JSON.parse(await readFile(config.state, "utf8"));
for (const table of [data.batches, data.controls, data.calls, data.scheduler.relations.add]) assert.equal(table.length, 0);
console.log({ retainedAfterClose: await retained() });
