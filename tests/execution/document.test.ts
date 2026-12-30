import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

test("清单和无调度任务展开不加载动作模型；定位文档也无需校验器", async t => {
  const loaded = new Set<string>();
  const hooks = registerHooks({ load(url, context, next) {
    loaded.add(url);
    return next(url, context);
  } });
  t.after(() => hooks.deregister());
  const { expandFields } = await import("@just-run/dsl");
  const { expandUnscheduled } = await import("@just-run/dsl/tasks");
  const root = join(import.meta.dirname, "../../plugins/declarations");
  const file = join(root, "jr.yaml");
  const schema = { $ref: "#/$defs/text", $defs: { text: { type: "string" } } };
  const doc = { exports: { actions: { count: { schema } }, cli: "$/missing" } };
  assert.deepEqual(expandFields(doc, file, [], ["actions"]), { exports: { actions: { count: { schema } } } });
  const input = { from: { $read: { raw: { $ref: "#/missing" } } } };
  const slots = new Map([["render", { slots: ["/from"] }], ["read", { opaque: ["/raw"] }]]);
  assert.deepEqual(expandUnscheduled({ run: { $render: input } }, slots).tasks[0].input, input);
  assert(!loaded.has(import.meta.resolve("@just-run/contracts")));

  const { documentation } = await import("@just-run/declarations/documentation");
  assert.deepEqual(await documentation({ files: [file] }), [{ status: "available", entry: join(root, "README.md") }]);
  const excluded = ["schema/", "execution/"]
    .map(path => new URL("../../plugins/" + path, import.meta.url).href);
  excluded.push(import.meta.resolve("@just-run/contracts/bindings"));
  for (const url of loaded) assert(!excluded.some(prefix => url.startsWith(prefix)) && !url.includes("/ajv/"), url);
});

test("JSON 副本独立，查重忽略对象键序但区分数组顺序", async () => {
  const { asJson, digest } = await import("@just-run/contracts/json");
  const items = [1, 2];
  const copy = asJson({ items, flag: true }, "input");
  items.reverse();
  assert.equal(digest(copy), digest({ flag: true, items: [1, 2] }));
  assert.notEqual(digest(copy), digest({ items, flag: true }));
});

test("JSON 和 YAML 不接受非有限数，解析时限制节点和深度", async () => {
  const { parseRequest } = await import("@just-run/dsl/document");
  assert.throws(() => parseRequest('{"n":1e999}', "json"), /\/n.*JSON/);
  assert.throws(() => parseRequest("n: .nan", "yaml"), /\/n.*JSON/);
  assert.throws(() => parseRequest("[".repeat(101) + "0" + "]".repeat(101), "json"), /过深/);
  const half = Array(49_999).fill(0); // 数组本身也占一个值，加上根共 100,001 个。
  assert.throws(() => parseRequest(JSON.stringify([half, half]), "json"), /过大/);
});

test("JSON 和 YAML 文档拒绝重复键；请求按 UTF-8 字节限长，回执解析不套用请求上限", async () => {
  const { parseJson, parseRequest } = await import("@just-run/dsl/document");
  const duplicate = '{"id":1,"\\u0069d":2}';
  assert.throws(() => parseRequest(duplicate, "json"), /重复键/);
  assert.throws(() => parseRequest("id: 1\nid: 2", "yaml"), /重复键/);

  const value = '"甲"';
  const limit = value + " ".repeat(1024 * 1024 - Buffer.byteLength(value));
  assert.equal(parseRequest(limit, "json"), "甲");
  assert.throws(() => parseRequest(limit + " ", "json"), /1 MiB/);
  assert.equal(parseJson(limit + " "), "甲");
});
