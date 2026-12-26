import assert from "node:assert/strict";
import { test } from "node:test";
import { expand, expandRequest, parseRequest } from "../../plugins/dsl/request.ts";

test("读文本不解释调度字段，展开请求时保留额度和前置关系并拒绝无效值", () => {
  const tasks = ["read", "write"].map(id => ({ id, run: { $job: {} } }));
  const limits = { cpu: 1 };
  const relations = { write: { dependsOn: ["read"] } };
  const read = (schedule: unknown) => parseRequest(JSON.stringify({ tasks, schedule }), "json");
  const registry = new Map();
  assert.deepEqual(expandRequest(read({ limits, relations }), registry).schedule, { limits, relations });

  const negative = read({ limits: { cpu: -1 }, relations });
  const cycle = read({ limits, relations: { ...relations, read: { observes: ["write"] } } });
  assert.throws(() => expandRequest(negative, registry), /\/schedule\/limits\/cpu/);
  assert.throws(() => expandRequest(cycle, registry), /\/schedule\/relations.*循环/);
});

test("变体独立覆盖引用的模板，显式写入相同的值也改变来源", () => {
  const base = { id: "business", options: { keep: true, duration: 5, label: "old", pages: [1, 2] } };
  const tasks = expand({
    defs: { base: structuredClone(base) },
    run: { $render: { $ref: "#/defs/base" } },
    variants: {
      edited: { $merge: [
        { options: { duration: 5, label: "first" } },
        { options: { label: null, pages: [3] } },
      ] },
      original: {},
    },
  }, new Map());

  assert.equal(tasks.length, 2);
  const byId = new Map(tasks.map(task => [task.id, task]));
  assert.deepEqual(byId.get("original")?.input, base);
  assert.equal(byId.get("original")?.sources["/options/duration"], "/defs/base/options/duration");
  const edited = byId.get("edited");
  assert(edited);
  assert.deepEqual(edited.input, {
    id: "business", options: { keep: true, duration: 5, label: null, pages: [3] },
  });
  assert.partialDeepStrictEqual(edited.sources, {
    "/options/keep": "/defs/base/options/keep",
    "/options/duration": "/variants/edited/$merge/0/options/duration",
    "/options/label": "/variants/edited/$merge/1/options/label",
    "/options/pages/0": "/variants/edited/$merge/1/options/pages/0",
  });
  assert(!Object.hasOwn(edited.sources, "/options/pages/1"));
});

test("同名调用在槽位里整体替换，在普通字段里仍按对象合并", () => {
  const before = { $read: { file: "a", page: 2 } };
  const after = { $read: { file: "b" } };
  const [task] = expand({
    run: { $render: { from: before, metadata: before } },
    variants: { edited: { from: after, metadata: after } },
  }, new Map([["render", { slots: ["/from"] }]]));

  assert.deepEqual(task.input, { from: { $read: { file: "b" } }, metadata: { $read: { file: "b", page: 2 } } });
  assert(!Object.hasOwn(task.sources, "/from/$read/page"));
  assert.equal(task.sources["/metadata/$read/page"], "/run/$render/metadata/$read/page");
});

test("拒绝未使用定义中的循环、作为动作名的保留字和数组形式的变体", () => {
  const run = { $read: {} };
  const registry = new Map();
  assert.throws(() => expand({ run, defs: { loop: { $ref: "#/defs/loop" } } }, registry), /\/defs\/loop.*循环/);
  assert.throws(() => expand({ run: { $merge: [] } }, registry), /\/run.*保留名/);
  assert.throws(() => expand({ run, variants: [{ diff: {} }] }, registry), /\/variants/);
});
