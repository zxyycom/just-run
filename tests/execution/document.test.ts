import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

test("展开声明和无调度请求、定位文档、读锁都无需 CLI、绑定、Schema 校验或执行层", async t => {
  const dir = await projectWorkspace(t);
  const file = await dir.put("jr.yaml", "exports: {actions: {count: ./parts/action.yml#/count}, cli: $/missing}");
  await dir.put("parts/action.yml", "count: {module: ./text.mjs#count, schema: ./contracts.json#/input}");
  const schema = { $ref: "#/$defs/text", $defs: { text: { type: "string" } } };
  await dir.put("parts/contracts.json", { input: schema });

  const plugins = ["cli/", "actions/", "execution/", "contracts/bindings.ts", "schema/"];
  const excluded = plugins.map(path => new URL("../../plugins/" + path, import.meta.url).href);
  excluded.push(new URL("../../vendor/scheduler-core/", import.meta.url).href);
  const policy = ["contracts/", "dsl/index.ts", "dsl/manifest.ts", "dsl/expansion.ts"]
    .map(path => new URL("../../plugins/" + path, import.meta.url).href);
  const blocked: string[] = [];
  let reading = true;
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.includes("/node_modules/ajv/") || excluded.some(prefix => url.startsWith(prefix))
        || (reading && policy.some(prefix => url.startsWith(prefix)))) {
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
  excluded.push(import.meta.resolve("@just-run/contracts"));
  const { expandFields, expandManifest } = await import("@just-run/dsl");
  assert.deepEqual(expandFields(raw, file, [], ["actions"]), {
    exports: { actions: { count: { module: "./parts/text.mjs#count", schema } } },
  });
  assert.throws(() => expandManifest(raw, file), /\/exports\/cli.*不存在/);

  const { expandUnscheduled } = await import("@just-run/dsl/tasks");
  const slots = new Map([
    ["render", { slots: ["/items/*"], callbacks: { "/done": {} } }],
    ["read", { opaque: ["/raw"] }],
  ]);
  const input = { items: [{ $read: { raw: { $ref: "#/missing" } } }], done: { $save: {} } };
  const { tasks } = expandUnscheduled({ run: { $render: input } }, slots);
  assert.deepEqual(tasks[0].input, input);
  assert.throws(() => expandUnscheduled({ run: { $render: { done: { $save: {}, extra: 1 } } } }, slots), /done.*单键/);
  assert.throws(() => expandUnscheduled({ run: { $render: { n: NaN } } }, slots), /\/n.*JSON/);

  excluded.pop(); // 这里只约束 DSL 展开不需要动作模型。
  const { documentation } = await import("@just-run/declarations/documentation");
  const entry = await dir.put("README.md", "# Example");
  assert.deepEqual(await documentation({ files: [file] }), [{ status: "available", entry }]);
  const { readLock } = await import("@just-run/sources/cache");
  const lock = dir.file("jr.lock");
  assert.deepEqual(Object.keys(await readLock(lock)), []);
  await dir.put("jr.lock", { plugins: {} });
  assert.deepEqual(Object.keys(await readLock(lock)), []);
  await dir.put("jr.lock", { plugins: [] });
  await assert.rejects(readLock(lock), /jr\.lock.*plugins.*需要对象/);
  assert.deepEqual(blocked, []);
});

test("JSON 复制按转义指针定位，摘要只忽略对象键序", async () => {
  const { child, isStringArray } = await import("@just-run/contracts/values");
  const { jsonPointer } = await import("@just-run/contracts");
  const { asJson, digest } = await import("@just-run/contracts/json");
  const key = "a/b~c";
  const items = [1, 2];
  const copy = asJson({ [key]: items, flag: true }, "input");
  assert.equal(child("#", key), "#/a~1b~0c");
  const { value } = jsonPointer(copy, "#/a~1b~0c", "ref");
  assert.deepEqual(value, items);
  assert.notEqual(value, items);
  assert.throws(() => jsonPointer(copy, "#/bad~2", "origin"), /origin.*转义/);
  assert.throws(() => jsonPointer(copy, "#/%GG", "origin"), /origin.*编码/);
  assert(!isStringArray(Array(1)));
  for (const bad of [Array(1), [Infinity]]) assert.throws(() => asJson({ [key]: bad }, "input"), /input\/a~1b~0c\/0/);
  assert.equal(digest(copy), digest({ flag: true, [key]: items }));
  assert.notEqual(digest(copy), digest({ [key]: [2, 1], flag: true }));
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
