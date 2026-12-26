import assert from "node:assert/strict";
import { test } from "node:test";
import { readAll } from "@just-run/declarations/manifest";
import { parseRequest } from "@just-run/dsl/document";
import { show } from "../../plugins/manager/index.ts";
import { actionManifest } from "../../scripts/tool-actions.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("随版清单只替换交付位置，保留嵌套数据和仍可用的默认动作", async t => {
  const { file, put } = await projectWorkspace(t);
  const extra = { commands: ["./raw.ts", null, false], nested: { plugins: [2, 1] } };
  const examples = [{ value: 1 }, { value: 2 }];
  const source = await readAll(await put("src/jr.yaml", {
    name: "sample", version: "1.0.0", description: "提供方说明", examples, extra,
    commands: { build: "./build.yaml" }, resources: { call: "./prepare.ts" },
    plugins: { devTool: { module: "./tool.ts", dev: true }, internal: "./helper.ts" },
    buildRuntime: { cmd: "./start.ts" }, buildWorkers: { job: "./worker.ts" }, deployment: { read: { action: "remote" } },
    defaultCli: "cmd", defaultService: "api", defaultAction: "write",
    exports: {
      cli: { cmd: "./cmd.ts" }, actions: { read: { module: "./read.ts", extra }, write: "./write.ts" },
      services: { api: { actions: ["read"] } }, triggers: { poll: {} }, custom: { actions: extra },
    },
  }));
  const actions = { read: { module: "../shared.mjs#read", extra } };
  const { content } = actionManifest(source, "2.0.0", actions);
  assert.deepEqual(parseRequest(content, "yaml"), {
    name: "sample", version: "2.0.0", description: "提供方说明", examples, extra,
    exports: { actions, custom: { actions: extra } },
  });
  await put("dist/jr.yaml", content);
  assert.partialDeepStrictEqual(await show({ in: file("dist"), kind: "action", name: "read" }), {
    description: "提供方说明", examples,
  });
  const selected = actionManifest(source, "2.0.0", { write: "write.mjs" }, ["guide.md"]);
  assert.partialDeepStrictEqual(parseRequest(selected.content, "yaml"), { defaultAction: "write", resources: ["guide.md"] });
});
