import assert from "node:assert/strict";
import { test } from "node:test";
import { compileResourcePolicy } from "../../plugins/execution/scheduling/resource-policy.ts";

// 核对批内额度与需求使用同一池、不同批不串账，不限定批号的编码。
function localKey(limits: Record<string, number>, name: string) {
  const key = Object.keys(limits).find(k => k.endsWith(":" + name));
  assert(key && !key.startsWith("shared:"), "缺少独立批内池：" + name);
  return key;
}

test("映射增加约束，组合、直接需求与批内池按实际份数同时记账", () => {
  const shared = Object.freeze({ gpu: 8, memory: 64, render: 4, cpu: 4 });
  const a = compileResourcePolicy(shared, "A", {
    resources: { preview: { render: 2 }, render: { gpu: 1, memory: 8 } },
    map: { gpu: "preview" }, limits: { gpu: 3, memory: 32 },
  });
  const b = compileResourcePolicy(shared, "B", { limits: { gpu: 2 } });
  const gpu = localKey(a.limits, "gpu");
  const memory = localKey(a.limits, "memory");
  const other = localKey(b.limits, "gpu");
  assert.notEqual(gpu, other);
  assert.deepEqual(a.limits, { [gpu]: 3, [memory]: 32 });
  assert.deepEqual(b.limits, { [other]: 2 });
  assert.deepEqual(a.uses({ gpu: 1, render: 1, memory: 1, cpu: 2 }), {
    "shared:gpu": 3, "shared:memory": 25, "shared:render": 3, "shared:cpu": 2,
    [gpu]: 3, [memory]: 25,
  });
});

test("批次不能新设共享容量，或借替代池、原型属性和内部前缀绕过原池", () => {
  const shared = { gpu: 0, cpu: 2 };
  assert.throws(() => compileResourcePolicy(shared, "A", { limits: { constructor: 1 } }), /constructor/);
  assert.throws(() => compileResourcePolicy(shared, "A", {
    resources: { other: { cpu: 1 } }, map: { gpu: "other" },
  }), /map\/gpu/);
  const a = compileResourcePolicy(shared, "A", { limits: { gpu: 1 } });
  assert.throws(() => a.uses({ "shared:gpu": 1 }), /shared:gpu/);
  assert.throws(() => a.uses({ gpu: -1 }), /uses\/gpu/);
});

test("组合别名可作映射目标和依赖，但不能作为直接需求或映射来源", () => {
  const shared = { cpu: 2 };
  const resources = { gpu: { cpu: 1 }, render: { gpu: 2 } };
  const policy = compileResourcePolicy(shared, "A", { resources, map: { cpu: "render" } });
  assert.deepEqual(policy.uses({ cpu: 1 }), { "shared:cpu": 2 });
  assert.throws(() => policy.uses({ gpu: 1 }), /gpu/);
  assert.throws(() => compileResourcePolicy(shared, "A", { resources, map: { gpu: "cpu" } }), /gpu/);
});
