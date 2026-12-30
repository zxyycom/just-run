import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { openActions } from "../../plugins/runtime/actions.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("只读组合不能执行非只读子动作", async t => {
  const { put, cleanup } = await projectWorkspace(t);
  const script = await put("write.mjs", "export let calls = 0; export default () => ++calls;");
  await put("write.yaml", "run: {$write: null}");
  const manifest = await put("jr.yaml", { exports: { actions: {
    read: { module: "./write.yaml", readOnly: true }, write: "./write.mjs",
  } } });
  const probe = await import(pathToFileURL(script).href);
  const project = await openActions(manifest);
  cleanup.defer(() => project.close());
  await assert.rejects(project.call("read", null), /只读/);
  assert.equal(probe.calls, 0);
  assert.equal(await project.call("write", null), 1);
  assert.equal(probe.calls, 1);
});

test("取消组合会中止已启动的子动作，并向父环境归还唯一的额度", async t => {
  const { put, cleanup } = await projectWorkspace(t);
  const script = await put("nested.mjs", `
    import { once } from "node:events";
    export const started = Promise.withResolvers();
    export let cancelled = false;
    export async function hold(_, { signal }) {
      started.resolve();
      await once(signal, "abort");
      cancelled = true;
      signal.throwIfAborted();
    }
    export const available = (_, ctx) => ctx.setUsage({ cpu: 1 }).ok;
  `);
  await put("hold.yaml", "run: {$hold: null}");
  const manifest = await put("jr.yaml", {
    limits: { cpu: 1 },
    exports: { actions: {
      via: "./hold.yaml", hold: { module: "./nested.mjs#hold", uses: { cpu: 1 } }, available: "./nested.mjs#available",
    } },
  });
  const probe = await import(pathToFileURL(script).href);
  const project = await openActions(manifest);
  cleanup.defer(() => project.close());
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)]);
  const work = project.call("via", null, { signal });
  try {
    await Promise.race([probe.started.promise, work.then(() => assert.fail("取消前调用已返回"))]);
    assert.equal(await project.call("available", null), false);
    assert(!signal.aborted, "只能由调用方取消，不能靠超时释放额度");
    cancel.abort();
    await assert.rejects(work, { status: "cancelled" });
    assert.equal(probe.cancelled, true);
    assert.equal(await project.call("available", null), true);
  } finally {
    cancel.abort();
  }
});
