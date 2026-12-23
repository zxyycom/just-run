import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { openProject } from "../../packages/runtime/project.ts";

async function nestedProject(t: TestContext) {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-nested-"));
  const file = (name: string) => join(dir.path, name);
  t.mock.property(process, "env", { JR_HOME: file("home") });
  let project: Awaited<ReturnType<typeof openProject>> | undefined;
  t.after(async () => {
    try { await project?.close(); } finally { await dir.remove(); }
  });
  await writeFile(file("nested.mjs"), `
    export let calls = 0;
    export let cancelled = false;
    export const started = Promise.withResolvers();
    export const write = () => ++calls;
    export const hold = async (_, ctx) => {
      started.resolve();
      await new Promise(resolve => ctx.signal.addEventListener("abort", resolve, { once: true }));
      cancelled = true;
      ctx.signal.throwIfAborted();
    };
    export const available = (_, ctx) => ctx.setUsage({ cpu: 1 }).ok;
  `);
  await writeFile(file("hold.yaml"), "run: {$hold: null}");
  await writeFile(file("write.yaml"), "run: {$write: null}");
  await writeFile(file("jr.yaml"), `limits: {cpu: 1}
exports:
  actions:
    via: ./hold.yaml
    read: {module: ./write.yaml, readOnly: true}
    write: ./nested.mjs#write
    hold: {module: ./nested.mjs#hold, uses: {cpu: 1}}
    available: ./nested.mjs#available
`);
  const probe = await import(pathToFileURL(file("nested.mjs")).href);
  project = await openProject(file("jr.yaml"));
  return { project, probe };
}

test("只读组合不能执行非只读子动作", async t => {
  const { project, probe } = await nestedProject(t);
  await assert.rejects(project.call("read", null), /只读/);
  assert.equal(probe.calls, 0);
  assert.equal(await project.call("write", null), 1);
  assert.equal(probe.calls, 1);
});

test("取消组合会中止已启动的子动作，并向父环境归还唯一的额度", async t => {
  const { project, probe } = await nestedProject(t);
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
