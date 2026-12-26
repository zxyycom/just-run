import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import { callAction } from "../../plugins/actions/index.ts";
import { actionFields, bindingOptions, findAction, readActions } from "../../plugins/actions/read.ts";
import { run } from "../../plugins/local/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("项目各自选取回调契约；附加声明不改变原动作的独立调用和普通请求", async t => {
  const { put, path } = await projectWorkspace(t);
  await put("echo.mjs", "export default input => ({ received: input });");
  const module = "../echo.mjs";
  const step = { resultSchema: { type: "string" } };
  const top = await put("a/jr.yaml", { textStep: step, exports: { actions: { echo: module } } });
  const write = (format: object) => put("b/jr.yaml", { exports: { actions: { echo: { module, format } } } });
  const inline = await write(step);
  const format = async () => findAction(await readActions(inline), "echo")?.spec.format;
  const consume = (value: unknown) => bindingOptions({ callbacks: { "/via": value } }, path, "editor").callbacks;
  const { fields } = await actionFields(top, undefined, ["textStep"]);
  for (const value of [fields.textStep, await format()]) {
    assert.deepEqual(consume(value)?.["/via"].resultSchema, { type: "string" });
  }

  await write({ ...step, permissions: ["write"] });
  const invalid = await format();
  assert.throws(() => consume(invalid), /callbacks.*\/via.*permissions/);
  const target = await put("request.yaml", { run: { $echo: { text: "hello" } } });
  const result = { received: { text: "hello" } };
  for (const file of [top, inline]) {
    assert.deepEqual(await callAction(file, "echo", { text: "hello" }), result);
    const reply = await run({ in: dirname(file), target });
    assert.equal(reply.exitCode, 0, reply.stderr);
    assert.deepEqual(JSON.parse(reply.stdout), [{ id: "default", result }]);
  }
});
