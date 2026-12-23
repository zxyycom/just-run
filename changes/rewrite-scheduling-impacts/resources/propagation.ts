import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Relations, type RelationEdit } from "../../../vendor/scheduler-core/src/relations.ts";

function meter() {
  return { collected: 0, evaluated: [] as string[], children: [] as string[], parents: 0, order: 0, repairs: 0, raised: 0 };
}
type Meter = ReturnType<typeof meter>;

// 为真实内核的两个内存副本分别计数，不切换子模块。计数点变化时拒绝沿用旧读数。
async function measured(version: "6d2e029" | "working") {
  const src = new URL("../../../vendor/scheduler-core/src/", import.meta.url);
  const probe = src.href + "relations.ts?" + version;
  const hooks = registerHooks({ load(url, context, next) {
    if (url !== probe && url !== src.href + "model.ts?6d2e029") return next(url, context);
    const file = url === probe ? "relations.ts" : "model.ts";
    let source = version === "working" ? readFileSync(new URL(file, src), "utf8")
      : execFileSync("git", ["show", version + ":src/" + file], { cwd: src, encoding: "utf8" });
    function patch(site: string, replacement: string) {
      assert.equal(source.split(site).length, 2, "请复核计数位置：" + site);
      source = source.replace(site, replacement);
    }
    const after = (site: string, statement: string) => patch(site, site + " " + statement);
    if (file === "relations.ts") {
      if (version === "6d2e029") patch('"./model.ts"', '"./model.ts?6d2e029"');
      patch("key => demands.keys(get(key).needs)", `function* (key) {
        work.live.collected++;
        for (const to of demands.keys(get(key).needs)) { work.live.children.push(to); yield to; }
      }`);
      after("for (const id of [...downstream].reverse()) {", "work.live.evaluated.push(id);");
      after("for (const from of demands.keys(row.needers)) {", "work.live.parents++;");
      if (version === "working") {
        after("function orderAfter(parent: Position, id: string) {", "work.live.order++;");
        patch("parent.level + 1n", "(work.live.raised++, parent.level + 1n)");
        patch("orderAfter(row, to);", "{ work.live.repairs++; orderAfter(row, to); }");
        after("const allowed = permitted(row);", "work.live.evaluated.push(id);");
        patch("for (const from of row.needers.keys()) if (get(from).allowed) return true;",
          "for (const from of row.needers.keys()) { work.live.parents++; if (get(from).allowed) return true; }");
        after("for (const to of row.needs.keys()) {", "work.live.children.push(to);");
      }
      source += "\nexport const work = {};";
    }
    return { shortCircuit: true, format: "module-typescript", source };
  } });
  try {
    const result: { Relations: typeof Relations; work: { live: Meter } } = await import(probe);
    assert.notEqual(result.Relations, Relations);
    return result;
  } finally {
    hooks.deregister();
  }
}

const baseline = await measured("6d2e029"), candidate = await measured("working");
const phase = () => ({ old: meter(), next: meter() });
type Phase = ReturnType<typeof phase>;

function comparison() {
  let old = new baseline.Relations(), next = new candidate.Relations(), direct = new Relations();
  function count(sample: Phase) {
    baseline.work.live = sample.old;
    candidate.work.live = sample.next;
  }
  function edit(input: RelationEdit, sample: Phase) {
    count(sample);
    const before = old.snapshot();
    const result = old.edit(input), plan = next.preview(input);
    assert.deepEqual(next.snapshot(), before);
    assert.deepEqual(plan, direct.edit(input));
    assert.deepEqual({ ...plan, changed: plan.changed.toSorted() }, { ...result, changed: result.changed.toSorted() });
    const snapshot = old.snapshot(), full = Relations.restore(snapshot);
    for (const { id } of snapshot.add) {
      assert.equal(old.needed(id), full.needed(id), id);
      assert.equal(old.allowed(id), full.allowed(id), id);
      assert.equal(next.allowed(id, plan), full.allowed(id), id);
    }
    assert.deepEqual(next.apply(plan), plan);
    assert.deepEqual(next.snapshot(), snapshot);
    assert.deepEqual(direct.snapshot(), snapshot);
    for (const { id } of snapshot.add) {
      assert.equal(next.needed(id), full.needed(id), id);
      assert.equal(next.allowed(id), full.allowed(id), id);
      assert.equal(direct.allowed(id), full.allowed(id), id);
    }
    return plan.changed.toSorted();
  }
  function restore(sample: Phase) {
    count(sample);
    const snapshot = old.snapshot();
    old = baseline.Relations.restore(snapshot);
    next = candidate.Relations.restore(snapshot);
    direct = Relations.restore(snapshot);
    assert.deepEqual(next.snapshot(), snapshot);
  }
  return { edit, restore, get current() { return next; } };
}

const scenarios = ["独占", "共享", "另有暂停", "两路互换", "改链尾", "链首反向", "宽入度"] as const;
function exercise(n: number, scenario: typeof scenarios[number]) {
  const graph = comparison();
  const build = phase(), rewire = phase(), holds = phase(), restore = phase(), first = phase();
  const swap = scenario === "两路互换", reverse = scenario === "链首反向", wide = scenario === "宽入度";
  const dynamic = reverse || wide || scenario === "改链尾";
  const chain = Array.from({ length: wide ? 1 : n }, (_, i) => "W" + i);
  const roots = Array.from({ length: wide ? n - 1 : 1 }, (_, i) => "B" + i);
  const extra = swap || dynamic;
  const held = scenario === "另有暂停";
  const work = extra ? [...chain, "X"] : chain;
  graph.edit({
    add: [{ id: "A" }, ...roots.map(id => ({ id })), ...work.map(id => ({ id, onDemand: true }))],
    needs: [
      ...chain.map((to, i) => ({ from: i ? chain[i - 1] : swap ? "X" : "A", to })),
      ...roots.map(from => ({ from, to: "W0" })),
      ...(extra ? [{ from: swap ? "A" : "B0", to: "X" }] : []),
    ],
    holds: [
      ...(held || scenario === "独占" ? [{ id: "B0", source: "manual" }] : []),
      ...(held ? [{ id: "A", source: "manual" }] : []),
      ...(swap ? [{ id: "A", source: "insert" }] : []),
    ],
  }, build);
  const expected = held ? [] : swap ? ["A", "B0", "X"] : scenario === "独占" ? ["A", ...chain].sort() : ["A"];
  function toggle(i: number, sample: Phase) {
    const remove = i % 2 === 1;
    const change = { holds: [
      ...(swap ? [{ id: "B0", source: "insert", remove }] : []),
      { id: "A", source: "insert", remove: swap ? !remove : remove },
    ] };
    assert.deepEqual(graph.edit(change, sample), expected);
  }
  for (let i = 0; i < n; i++) {
    const remove = i % 2 === 1;
    if (dynamic) assert.deepEqual(graph.edit({ needs: [
      { from: "X", to: reverse ? "W0" : chain.at(-1)!, remove },
      ...(reverse ? [{ from: "W0", to: "X", remove: !remove }] : []),
    ] }, rewire), []);
    toggle(i, holds);
  }
  graph.restore(restore);
  toggle(0, first);
  for (const [sample, calls] of [[holds, n], [first, 1]] as const) {
    const toX = reverse ? Math.ceil(calls / 2) : 0;
    assert.equal(sample.old.evaluated.length, calls * (chain.length + (swap ? 3 : 1)) + toX);
    assert.equal(sample.next.collected, 0);
    assert.equal(sample.next.order, 0);
    const touched = scenario === "独占" ? ["A", ...chain] : held ? ["A"] : [...expected, "W0"];
    assert.deepEqual(sample.next.evaluated.toSorted(), Array(calls).fill(touched).flat().sort());
    assert(sample.next.children.every(id => touched.includes(id)));
  }
  return { build, rewire, holds, restore, first };
}

const rows = [];
for (const n of [2, 4, 8, 16]) {
  for (const scenario of scenarios) {
    const phases = exercise(n, scenario);
    for (const [stage, { old, next }] of Object.entries(phases)) {
      if (!old.evaluated.length || (stage !== "holds" && stage !== "rewire" && n !== 16)) continue;
      rows.push({ n, scenario, stage, collected: old.collected + "/" + next.collected,
        evaluated: old.evaluated.length + "/" + next.evaluated.length, children: old.children.length + "/" + next.children.length,
        parents: old.parents + "/" + next.parents, order: next.order, repairs: next.repairs, raised: next.raised });
    }
  }
}
// A → S，S 有自身需求；D 孤立且仅按需。另一份暂停替换原来源时不应下探 S。
const explicit = comparison(), hold = { id: "D", source: "manual" };
explicit.edit({
  add: [{ id: "A" }, { id: "S" }, { id: "D", onDemand: true }],
  needs: [{ from: "A", to: "S" }], holds: [hold],
}, phase());
const manual = { id: "A", source: "manual" };
assert.deepEqual(explicit.edit({ holds: [manual, { ...hold, remove: true }] }, phase()), ["A"]);
assert(explicit.current.needed("S") && explicit.current.allowed("S"));
assert(!explicit.current.held("D") && !explicit.current.needed("D") && !explicit.current.allowed("D"));
const replace = phase();
assert.deepEqual(explicit.edit({ holds: [{ ...manual, remove: true }, { id: "A", source: "insert" }] }, replace), []);
assert.deepEqual(replace.next.evaluated, ["A"]);
assert.deepEqual(replace.next.children, []);

// 只有最后一位父位置还能提供许可，求值两个位置也可能查遍所有父边。
const fan = comparison(), last = phase();
const parents = Array.from({ length: 16 }, (_, i) => "P" + i);
fan.edit({
  add: [...parents.map(id => ({ id })), { id: "W", onDemand: true }],
  needs: parents.map(from => ({ from, to: "W" })),
  holds: parents.slice(1, -1).map(id => ({ id, source: "manual" })),
}, phase());
assert.deepEqual(fan.edit({ holds: [{ id: "P0", source: "manual" }] }, last), ["P0"]);
assert.deepEqual(last.next.evaluated, ["P0", "W"]);
assert.equal(last.old.parents, 16);
assert.equal(last.next.parents, 16);
console.table(rows);
