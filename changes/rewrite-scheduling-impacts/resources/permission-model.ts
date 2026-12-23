import assert from "node:assert/strict";

// 位置编号就是固定的需求拓扑序。只把本批待算的位置放进小根堆。
function enqueue(heap: number[], id: number) {
  let i = heap.length;
  while (i) {
    const parent = Math.floor((i - 1) / 2);
    if (heap[parent] <= id) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = id;
}

function pop(heap: number[]) {
  const first = heap[0], last = heap.pop()!;
  if (!heap.length) return first;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1;
    if (child + 1 < heap.length && heap[child + 1] < heap[child]) child++;
    if (last <= heap[child]) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = last;
  return first;
}

// 只模拟两个独立暂停来源，输入已校验。自身是否有需求与入边无关。
type Hold = { id: number; source: number; remove: boolean };

function fixedGraph(needers: number[][], own: Set<number>) {
  const needs = needers.map((): number[] => []);
  const allowed = needers.map((_, id) => own.has(id));
  for (const [id, parents] of needers.entries()) {
    for (const from of parents) {
      assert(from < id);
      needs[from].push(id);
      allowed[id] ||= allowed[from];
    }
  }
  const held = needers.map(() => 0);

  function preview(edits: Hold[]) {
    const masks = new Map<number, number>(), changes = new Map<number, boolean>();
    const scheduled = new Set<number>(), heap: number[] = [];
    let visits = 0, reads = 0, forwards = 0;
    function schedule(id: number) {
      if (scheduled.has(id)) return;
      scheduled.add(id);
      enqueue(heap, id);
    }
    for (const { id, source, remove } of edits) {
      const mask = masks.get(id) ?? held[id];
      masks.set(id, remove ? mask & ~source : mask | source);
      schedule(id);
    }
    while (heap.length) {
      const id = pop(heap);
      visits++;
      const next = !(masks.get(id) ?? held[id]) && (own.has(id) || needers[id].some(from => {
        reads++;
        return changes.get(from) ?? allowed[from];
      }));
      if (next === allowed[id]) continue;
      changes.set(id, next);
      for (const child of needs[id]) {
        forwards++;
        schedule(child);
      }
    }
    return { visits, reads, forwards, changed: [...changes.keys()], publish() {
      for (const [id, mask] of masks) held[id] = mask;
      for (const [id, value] of changes) allowed[id] = value;
    } };
  }
  return { held, allowed, preview };
}

// 对照按整张图的最终暂停掩码从头求值；候选只收到来源差异，故意先交下游。
function fixture(needers: number[][], ownDemand: number[]) {
  const own = new Set(ownDemand);
  const graph = fixedGraph(needers, own);
  function full(masks: number[]) {
    const expected: boolean[] = [];
    for (const [id, parents] of needers.entries()) {
      expected.push(!masks[id] && (own.has(id) || parents.some(from => expected[from])));
    }
    return expected;
  }
  let held = needers.map(() => 0), allowed = full(held);
  return (next: number[]) => {
    const edits: Hold[] = [], expected = full(next);
    for (let id = next.length - 1; id >= 0; id--) {
      for (const source of [1, 2]) if ((next[id] ^ held[id]) & source) {
        edits.push({ id, source, remove: !(next[id] & source) });
      }
    }
    const plan = graph.preview(edits);
    assert.deepEqual(graph.held, held);
    assert.deepEqual(graph.allowed, allowed);
    assert.deepEqual(plan.changed.toSorted((a, b) => a - b), expected.flatMap((value, id) => value === allowed[id] ? [] : [id]));
    plan.publish();
    assert.deepEqual(graph.held, next);
    assert.deepEqual(graph.allowed, expected);
    held = next;
    allowed = expected;
    return { ...plan, allowed: graph.allowed };
  };
}

for (const n of [2, 4, 8, 16]) {
  const graph = [[], [], [0, 1], ...Array.from({ length: n - 1 }, (_, i) => [i + 2])];
  for (const support of ["独占", "共享", "另有暂停"]) {
    const apply = fixture(graph, [0, 1]);
    const a = support === "另有暂停" ? 1 : 0, b = support === "共享" ? 0 : 1;
    const chain = Array<number>(n).fill(0);
    apply([a, b, ...chain]);
    let visits = 0, changes = 0, reads = 0, forwards = 0;
    for (let i = 0; i < n; i++) {
      const plan = apply([i % 2 ? a : a | 2, b, ...chain]);
      visits += plan.visits;
      changes += plan.changed.length;
      reads += plan.reads;
      forwards += plan.forwards;
    }
    assert.equal(visits, n * (support === "独占" ? n + 1 : support === "共享" ? 2 : 1));
    console.log({ length: n, support, visits, changes, reads, forwards });
  }
}

// A → X → W → Y，B → W。同批解除 A、暂停 B；W 不失去许可，Y 不求值。
const joined = [[], [], [0], [2, 1], [3]];
const swap = fixture(joined, [0, 1]);
swap([1, 0, 0, 0, 0]);
const plan = swap([0, 1, 0, 0, 0]);
assert.deepEqual(plan.changed.toSorted(), [0, 1, 2]);
assert.equal(plan.visits, 4);

// W 仅余最后一条路径；只求值两处并不等于只读两条边。
const roots = Array.from({ length: 16 }, (_, i) => i);
const shared = fixture([...roots.map(() => []), roots], roots);
shared([...roots.map(id => +(id !== 0 && id !== 15)), 0]);
const last = shared([...roots.map(id => +(id !== 15)), 0]);
assert.equal(last.visits, 2);
assert.equal(last.reads, 16);

const states = Array.from({ length: 256 }, (_, i) => [i & 3, i >> 2 & 3, i >> 4 & 3, i >> 6 & 3, 0]);
for (const before of states) {
  const apply = fixture(joined, [0, 1]);
  for (const after of states) {
    apply(before);
    apply(after);
  }
}
console.log({ distinctTransitions: states.length ** 2 });

// A → S，S 自带需求；孤立的 D 仅按需。暂停 A 并解除 D 时，只有 A 的许可变化。
const explicit = fixture([[], [0], []], [0, 1]);
assert.deepEqual(explicit([0, 0, 1]).changed, []);
const released = explicit([1, 0, 0]);
assert.deepEqual(released.changed, [0]);
assert.deepEqual(released.allowed, [false, true, false]);
