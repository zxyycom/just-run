import assert from "node:assert/strict";
import { test } from "node:test";
import { expand, expandRequest } from "../../plugins/dsl/request.ts";
import { expandUnscheduled } from "../../plugins/dsl/tasks.ts";

test("无调度入口不能丢弃策略；完整展开保留本批额度和关系", () => {
  const tasks = ["read", "write"].map(id => ({ id, run: { $job: {} } }));
  const schedule = { limits: { cpu: 0 }, relations: { write: { dependsOn: ["read"] } } };
  const registry = new Map();
  assert.throws(() => expandUnscheduled(structuredClone({ tasks, schedule }), registry), /\/schedule/);
  assert.deepEqual(expandRequest(structuredClone({ tasks, schedule }), registry).schedule, schedule);
  const invalid = { ...schedule, limits: { cpu: -1 } };
  assert.throws(() => expandRequest({ tasks, schedule: invalid }, registry), /\/schedule\/limits\/cpu/);
});

test("变体不改模板；相同值也换来源，数组整体替换", () => {
  const base = { options: { keep: true, duration: 5, label: "old", pages: [1, 2] } };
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
  const original = tasks.find(task => task.id === "original");
  assert.deepEqual(original?.input, base);
  assert.equal(original?.sources["/options/duration"], "/defs/base/options/duration");
  const edited = tasks.find(task => task.id === "edited");
  assert(edited);
  assert.deepEqual(edited.input, { options: { keep: true, duration: 5, label: null, pages: [3] } });
  assert.equal(edited.sources["/options/duration"], "/variants/edited/$merge/0/options/duration");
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
