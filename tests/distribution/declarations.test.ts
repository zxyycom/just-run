import assert from "node:assert/strict";
import { test } from "node:test";
import declarations from "../../plugins/declarations/index.ts";
import { preflight } from "../../plugins/schema/preflight.ts";
import { object, type Binding, type Json } from "../../plugins/contracts/model.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("静态生成回调时区分入参和异步返回；预检不把占位当成上传内容", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("input.ts", `
    export interface GenerateInput {
      image: string
      upload: (source: string) => Promise<number>
    }
    throw new Error("不得执行作者模块");
  `);
  const generated = declarations({ file, export: "GenerateInput" });
  assert.deepEqual(generated.callbacks, { "/upload": { schema: { type: "string" }, resultSchema: { type: "number" } } });
  const registry = new Map<string, Omit<Binding, "plugin">>([
    ["generate", { version: "1", ...generated }],
    ["send", { version: "1", schema: { type: "string" } }],
  ]);
  function check(image: Json, upload: Json) {
    preflight(expand({ run: { $generate: { image, upload } } }, registry), registry);
  }
  check("ok", { $send: {} });
  assert.throws(() => check(42, { $send: {} }), /image.*schema/);
  assert.throws(() => check("ok", { $send: "ok" }), /upload.*占位/);
});

test("同键回调只执行一次，调用方各自核对实参和共享结果", async () => {
  const sent: Json[] = [];
  const plugin: Binding["plugin"] = {
    default(input, ctx) {
      assert(object(input));
      return ctx.call(input.upload, input.image);
    },
  };
  const text = { type: "string" };
  const registry = new Map<string, Binding>([
    ["url", { version: "1", plugin, callbacks: { "/upload": { schema: text, resultSchema: text } } }],
    ["info", { version: "1", plugin, callbacks: { "/upload": { schema: text, resultSchema: { type: "object" } } } }],
    ["send", { version: "1", plugin: {
      key: () => "same",
      default(input) { sent.push(input); return {}; },
    } }],
  ]);
  const runtime = createRuntime(registry);
  const signal = new AbortController().signal;
  const call = (action: string, image: Json) => runtime.call(action, { image, upload: { $send: {} } }, signal);
  await assert.rejects(call("url", 42), /upload.*回调输入/);
  assert.deepEqual(sent, []);
  await assert.rejects(call("url", "first"), /upload.*回调返回/);
  assert.deepEqual(await call("info", "second"), {});
  await assert.rejects(call("url", "last"), /upload.*回调返回/);
  assert.deepEqual(sent, ["first"]);
});
