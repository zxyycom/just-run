import assert from "node:assert/strict";
import { test } from "node:test";
import { readAll } from "@just-run/declarations/manifest";
import { parseRequest } from "@just-run/dsl/document";
import { actionManifest } from "../../scripts/tool-actions.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("随版动作保留提供方说明和扩展数据，不带源码命令、绑定或工作进程", async t => {
  const { put } = await projectWorkspace(t);
  const extra = { commands: ["./raw.ts", null, false] };
  const source = await readAll(await put("jr.yaml", {
    name: "sample", description: "提供方说明", extra,
    plugins: { internal: "./helper.ts" }, buildWorkers: { job: "./worker.ts" },
    exports: { cli: { cmd: "./cmd.ts" }, actions: { read: "./read.ts", write: "./write.ts" } },
  }));
  const actions = { read: "../shared.mjs#read" };
  const { content } = actionManifest(source, "2.0.0", actions);
  assert.deepEqual(parseRequest(content, "yaml"), {
    name: "sample", version: "2.0.0", description: "提供方说明", extra, exports: { actions },
  });
});
