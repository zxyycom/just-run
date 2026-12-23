// 独立进程中的定点计数。原模块和计数副本跑相同输入；不改工作树和全局原型。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Relations } from "../../../vendor/scheduler-core/src/relations.ts";

const kinds = ["来源", "等待", "waiting", "successors", "holds", "releases"] as const;
type Kind = typeof kinds[number];
type Measured = Relations & { index(kind: Kind): Set<string> | Map<string, unknown> | undefined };

async function countedModule() {
  const probe = import.meta.resolve("../../../vendor/scheduler-core/src/relations.ts") + "?count-copies";
  const hooks = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== probe) return result;
    const source = String(result.source), site = "export class Relations {";
    assert.equal(source.split(site).length, 2, "Relations 入口变化，请复核探针");
    return { ...result, source: source.replace(site, site + `
      index(kind) {
        const owner = this.#get("owner");
        if (kind === "来源") return owner.needs.get("work");
        if (kind === "等待") return owner.holds.get("insert");
        return owner[kind];
      }
    `) };
  } });
  try {
    const module: { Relations: new () => Measured } = await import(probe);
    return module.Relations;
  } finally {
    hooks.deregister();
  }
}

// 按旧集合的默认迭代器实际交出的成员计数。先用已知复制校准，防止探针失配却报告 0。
function measure(graph: Measured, kind: Kind, size: number, edit: () => void) {
  const index = graph.index(kind);
  if (!index) {
    assert(kind === "来源" && size === 0);
    edit();
    return 0;
  }
  assert.equal(index.size, size);
  let reads = 0;
  const original = index[Symbol.iterator].bind(index);
  Object.defineProperty(index, Symbol.iterator, { configurable: true, value: function* () {
    for (const row of original()) { reads++; yield row; }
  } });
  try {
    if (index instanceof Set) new Set(index);
    else new Map(index);
    assert.equal(reads, size, "已知复制未被计入");
    reads = 0;
    edit();
    return reads;
  } finally {
    Reflect.deleteProperty(index, Symbol.iterator);
  }
}

function exercise(graph: Relations, n: number, width: number, kind: Kind) {
  const ids = Array.from({ length: n }, (_, i) => "k" + i);
  if (kind === "来源") graph.edit({ add: [{ id: "owner" }, { id: "work", onDemand: true }] });
  else graph.edit({
    add: [{ id: "owner", observes: kind === "waiting" ? ids : undefined },
      ...ids.map(id => ({ id, observes: kind === "successors" ? ["owner"] : undefined }))],
    holds: kind === "等待" ? [{ id: "owner", source: "insert", until: ids }]
      : kind === "holds" ? ids.map(id => ({ id: "owner", source: id, until: id }))
      : kind === "releases" ? ids.map(id => ({ id, source: "insert", until: "owner" })) : [],
  });
  let reads = 0;
  for (let i = 0; i < n; i += width) {
    const group = ids.slice(i, i + width);
    const edit = () => {
      if (kind === "来源") {
        graph.edit({ needs: group.map(source => ({ from: "owner", to: "work", source })) });
        assert(graph.allowed("work"));
      } else if (kind === "releases") {
        graph.edit({ holds: group.map(id => ({ id, source: "insert", remove: true })) });
      } else {
        const { released } = graph.edit({ settle: group.map(id => ({ id, ok: true })) });
        if (kind === "等待") {
          const last = i + group.length === n;
          assert.deepEqual(released, last ? [{ id: "owner", source: "insert" }] : []);
          assert.equal(graph.allowed("owner"), last);
        }
      }
    };
    if (graph instanceof Counted) reads += measure(graph, kind, kind === "来源" ? i : n - i, edit);
    else edit();
  }
  if (kind === "来源") assert.deepEqual(graph.demands("owner").map(row => row.source).sort(), ids.sort());
  assert(!graph.waiting("owner") && !graph.hasSuccessors("owner") && !graph.hasHolds);
  return { snapshot: graph.snapshot(), reads };
}

const Counted = await countedModule();
let repeated = 0;
for (const kind of kinds) {
  for (const n of [2, 4, 8, 16]) {
    const counts = [];
    for (const width of [1, n]) {
      const expected = exercise(new Relations(), n, width, kind);
      const { snapshot, reads } = exercise(new Counted(), n, width, kind);
      assert.deepEqual(snapshot, expected.snapshot);
      if (kind === "来源" || kind === "等待") repeated += reads;
      counts.push(reads);
    }
    const [separate, together] = counts;
    console.log(kind, { n, separate, together });
  }
}
assert.equal(repeated, 0, "编辑不应枚举已有需求来源或剩余等待条件");
