import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Relations, type RelationEdit } from "../../../vendor/scheduler-core/src/relations.ts";

// 只统计最终求值访问的位置。不计建图、输入检查、查环和读取结果。
async function measuredRelations() {
  const probe = import.meta.resolve("../../../vendor/scheduler-core/src/relations.ts") + "?propagation";
  const hooks = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== probe) return result;
    assert(result.source);
    const source = typeof result.source === "string" ? result.source : new TextDecoder().decode(result.source);
    const site = "for (const id of [...downstream].reverse()) {";
    assert.equal(source.split(site).length, 2, "需求传播入口已变化，请重新校准");
    return { ...result, source: "export const visited = [];\n" + source.replace(site, site + " visited.push(id);") };
  } });
  try {
    const measured: { Relations: typeof Relations; visited: string[] } = await import(probe);
    assert.notEqual(measured.Relations, Relations);
    return measured;
  } finally {
    hooks.deregister();
  }
}

const measured = await measuredRelations();
type Support = "独占" | "共享" | "另有暂停";

function exercise(length: number, support: Support) {
  const graph = new measured.Relations();
  const original = new Relations();
  const chain = Array.from({ length }, (_, i) => "W" + i);
  const setup: RelationEdit = {
    add: [{ id: "A" }, { id: "B" }, ...chain.map(id => ({ id, onDemand: true }))],
    needs: [{ from: "B", to: chain[0] }, ...chain.map((to, i) => ({ from: i ? chain[i - 1] : "A", to }))],
    holds: support === "共享" ? [] : [{ id: "B", source: "manual" }],
  };
  graph.edit(setup);
  original.edit(setup);
  if (support === "另有暂停") {
    const hold = { holds: [{ id: "A", source: "manual" }] };
    graph.edit(hold);
    original.edit(hold);
  }
  let visits = 0, changes = 0;
  for (let i = 0; i < length; i++) {
    const remove = i % 2 === 1;
    const edit = { holds: [{ id: "A", source: "insert", remove }] };
    measured.visited.length = 0;
    const revision = graph.revision;
    const result = graph.edit(edit);
    assert.deepEqual(result, original.edit(edit));
    assert.equal(result.revision, revision + 1);
    assert.equal(graph.held("A", "insert"), !remove);
    assert.equal(graph.allowed("A"), support !== "另有暂停" && remove);
    for (const id of chain) {
      assert(graph.needed(id));
      assert.equal(graph.allowed(id), support === "共享" || (support === "独占" && remove));
    }
    const expected = support === "独占" ? ["A", ...chain] : support === "共享" ? ["A"] : [];
    assert.deepEqual(result.changed.toSorted(), expected.toSorted());
    assert(expected.every(id => measured.visited.includes(id)), "独占链上每个变化都应计到");
    visits += measured.visited.length;
    changes += result.changed.length;
  }
  assert.deepEqual(graph.snapshot(), original.snapshot());
  assert.deepEqual(Relations.restore(graph.snapshot()).snapshot(), graph.snapshot());
  return { length, support, visits, changes };
}

for (const n of [2, 4, 8, 16]) {
  for (const support of ["独占", "共享", "另有暂停"] as const) console.log(exercise(n, support));
}

// 直接对照未插桩的内核：入度不能代替 onDemand。
const explicit = new Relations();
const hold = { id: "D", source: "manual" };
explicit.edit({
  add: [{ id: "A" }, { id: "S" }, { id: "D", onDemand: true }],
  needs: [{ from: "A", to: "S" }],
  holds: [hold],
});
const released = explicit.edit({ holds: [{ id: "A", source: "manual" }, { ...hold, remove: true }] });
assert.deepEqual(released.changed, ["A"]);
assert.deepEqual(released.released, [hold]);
assert(!explicit.allowed("A"));
assert(explicit.needed("S") && explicit.allowed("S"));
assert(!explicit.held("D") && !explicit.needed("D") && !explicit.allowed("D"));
