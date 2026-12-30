import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { callAction } from "../../plugins/actions/index.ts";
import { actionFields, bindingOptions, findAction } from "../../plugins/actions/read.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("附加字段只在被选为回调时校验，不改变独立调用和 global-jr run 的输入", async t => {
  const { put, path, home } = await projectWorkspace(t);
  await put("echo.mjs", "export default input => ({ received: input });");
  const step = { resultSchema: { type: "string" } };
  const echo = { module: "./echo.mjs", format: { ...step, permissions: ["write"] } };
  const file = await put("jr.yaml", { textStep: step, exports: { actions: { echo } } });
  const { declarations, fields } = await actionFields(file, undefined, ["textStep"]);
  const consume = (value: unknown) => bindingOptions({ callbacks: { "/via": value } }, path, "editor").callbacks;
  assert.deepEqual(consume(fields.textStep)?.["/via"].resultSchema, step.resultSchema);
  const format = findAction(declarations, "echo")?.spec.format;
  assert.throws(() => consume(format), /callbacks.*\/via.*permissions/);

  await put("request.yaml", { run: { $echo: { text: "hello" } } });
  const result = { received: { text: "hello" } };
  assert.deepEqual(await callAction(file, "echo", { text: "hello" }), result);
  const reply = spawnSync(process.execPath, [sourceLauncher, "run", "request.yaml"], {
    cwd: path, encoding: "utf8", timeout: 15_000, windowsHide: true,
    env: { HOME: path, USERPROFILE: path, JR_HOME: home, JR_INVOKED_AS: "global-jr", SystemRoot: process.env.SystemRoot },
  });
  if (reply.error) throw reply.error;
  assert.equal(reply.status, 0, reply.stderr);
  assert.equal(reply.stderr, "");
  assert.deepEqual(JSON.parse(reply.stdout), [{ id: "default", result }]);
});
