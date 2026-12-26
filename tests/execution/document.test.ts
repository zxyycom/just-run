import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

test("读清单和外部数据不加载执行层或调度内核，路径和 Schema 各自保留来源", async t => {
  const dir = await projectWorkspace(t);
  const file = await dir.put("jr.yaml", "exports: {actions: {count: ./parts/action.yml#/count}}");
  await dir.put("parts/action.yml", "count: {module: ./text.mjs#count, schema: ./contracts.json#/input}");
  const schema = { $ref: "#/$defs/text", $defs: { text: { type: "string" } } };
  await dir.put("parts/contracts.json", { input: schema });

  const excluded = ["../../plugins/execution/", "../../vendor/scheduler-core/"]
    .map(path => new URL(path, import.meta.url).href);
  const hooks = registerHooks({
    load(url, context, next) {
      if (excluded.some(prefix => url.startsWith(prefix))) throw new Error("普通展开加载了 " + url);
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { expandManifest } = await import("../../plugins/dsl/index.ts");
  const { readDocument } = await import("../../plugins/dsl/document.ts");
  assert.deepEqual(expandManifest(await readDocument(file), file), {
    exports: { actions: { count: { module: "./parts/text.mjs#count", schema } } },
  });
});

test("JSON 和 YAML 文档拒绝重复键；请求按 UTF-8 字节限长，回执解析不套用请求上限", async () => {
  const { maxDocumentBytes, parseJson, parseRequest } = await import("../../plugins/dsl/document.ts");
  const duplicate = '{"id":1,"\\u0069d":2}';
  assert.throws(() => parseJson(duplicate), /重复键/);
  assert.throws(() => parseRequest(duplicate, "json"), /重复键/);
  assert.throws(() => parseRequest("id: 1\nid: 2", "yaml"), /重复键/);

  assert.equal(maxDocumentBytes, 1024 * 1024);
  const value = '"甲"';
  const limit = value + " ".repeat(maxDocumentBytes - Buffer.byteLength(value));
  assert.equal(parseRequest(limit, "json"), "甲");
  assert.throws(() => parseRequest(limit + " ", "json"), /1 MiB/);
  assert.equal(parseJson(limit + " "), "甲");
});
