import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

test("读文档无需清单策略，展开声明无需 CLI、绑定、Schema 校验或执行层", async t => {
  const dir = await projectWorkspace(t);
  const file = await dir.put("jr.yaml", "exports: {actions: {count: ./parts/action.yml#/count}, cli: $/missing}");
  await dir.put("parts/action.yml", "count: {module: ./text.mjs#count, schema: ./contracts.json#/input}");
  const schema = { $ref: "#/$defs/text", $defs: { text: { type: "string" } } };
  await dir.put("parts/contracts.json", { input: schema });

  const plugins = ["cli/", "project/", "execution/", "contracts/bindings.ts", "contracts/schema.ts"];
  const excluded = plugins.map(path => new URL("../../plugins/" + path, import.meta.url).href);
  excluded.push(new URL("../../vendor/scheduler-core/", import.meta.url).href);
  const policy = ["contracts/", "dsl/index.ts", "dsl/manifest.ts", "dsl/expansion.ts"]
    .map(path => new URL("../../plugins/" + path, import.meta.url).href);
  const blocked: string[] = [];
  let reading = true;
  const hooks = registerHooks({
    load(url, context, next) {
      if (excluded.some(prefix => url.startsWith(prefix)) || (reading && policy.some(prefix => url.startsWith(prefix)))) {
        blocked.push(url);
        throw new Error("不应加载 " + url);
      }
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { readDocument } = await import("@just-run/dsl/document");
  const raw = await readDocument(file);
  reading = false;
  const { expandFields, expandManifest } = await import("@just-run/dsl");
  assert.deepEqual(expandFields(raw, file, [], ["actions"]), {
    exports: { actions: { count: { module: "./parts/text.mjs#count", schema } } },
  });
  assert.throws(() => expandManifest(raw, file), /\/exports\/cli.*不存在/);
  assert.deepEqual(blocked, []);
});

test("JSON 和 YAML 不接受非有限数，解析时限制节点和深度", async () => {
  const { parseRequest } = await import("@just-run/dsl/document");
  assert.throws(() => parseRequest('{"n":1e999}', "json"), /\/n.*JSON/);
  assert.throws(() => parseRequest("n: .nan", "yaml"), /\/n.*JSON/);
  assert.throws(() => parseRequest("[".repeat(101) + "0" + "]".repeat(101), "json"), /过深/);
  assert.throws(() => parseRequest(JSON.stringify(Array(100_000).fill(0)), "json"), /过大/);
});

test("JSON 和 YAML 文档拒绝重复键；请求按 UTF-8 字节限长，回执解析不套用请求上限", async () => {
  const { maxDocumentBytes, parseJson, parseRequest } = await import("@just-run/dsl/document");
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
