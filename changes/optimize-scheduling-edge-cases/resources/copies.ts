// 独立进程中的定点计数。原模块和计数副本跑相同输入；不改工作树和全局原型。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Relations, type RelationEdit } from "../../../vendor/scheduler-core/src/relations.ts";

const kinds = ["来源", "等待", "waiting", "successors", "holds", "releases"] as const;
type Kind = typeof kinds[number];
type Measured = Relations & { index(kind: Kind): Set<string> | Map<string, unknown> | undefined };

async function countedModule() {
  const probe = import.meta.resolve("../../../vendor/scheduler-core/src/relations.ts") + "?count-copies";
  const hooks = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== probe) return result;
    assert(result.source, "未取得 Relations 源码");
    const source = typeof result.source === "string" ? result.source : new TextDecoder().decode(result.source);
    const site = "export class Relations {";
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
    assert.notEqual(module.Relations, Relations, "计数副本必须与原模块隔离");
    return module.Relations;
  } finally {
    hooks.deregister();
  }
}

// 只计 edit 经下列四种迭代器取出的旧成员，不计按键访问、校准或断言中的查询。
function measure(graph: Measured, kind: Kind, size: number, change: RelationEdit) {
  const index = graph.index(kind);
  if (!index) {
    assert(kind === "来源" && size === 0);
    return { result: graph.edit(change), reads: 0 };
  }
  assert.equal(index.size, size, kind);
  let reads = 0;
  const methods = [Symbol.iterator, "keys", "values", "entries"] as const;
  assert(methods.every(method => !Object.hasOwn(index, method)), "目标索引已有自定义迭代方法");
  try {
    for (const method of methods) {
      const original = index[method].bind(index);
      Object.defineProperty(index, method, { configurable: true, value: function* () {
        for (const row of original()) { reads++; yield row; }
      } });
    }
    if (index instanceof Set) new Set(index);
    else new Map(index);
    assert.equal(reads, size, "已知复制未被计入");
    assert.equal([...index.keys()].length, size);
    assert.equal(reads, size * 2, "已知枚举未被计入");
    reads = 0;
    const result = graph.edit(change);
    return { result, reads };
  } finally {
    for (const method of methods) Reflect.deleteProperty(index, method);
  }
}

function initial(kind: Kind, ids: string[]): RelationEdit {
  const owner = { id: "owner" };
  const peers = ids.map(id => ({ id }));
  const add = [owner, ...peers];
  switch (kind) {
    case "来源": return { add: [owner, { id: "work", onDemand: true }] };
    case "等待": return { add, holds: [{ id: "owner", source: "insert", until: ids }] };
    case "waiting": return { add: [{ ...owner, observes: ids }, ...peers] };
    case "successors": return { add: [owner, ...ids.map(id => ({ id, observes: ["owner"] }))] };
    case "holds": return { add, holds: ids.map(id => ({ id: "owner", source: id, until: id })) };
    case "releases": return { add, holds: ids.map(id => ({ id, source: "insert", until: "owner" })) };
  }
}

function exercise(kind: Kind, n: number, width: number) {
  const ids = Array.from({ length: n }, (_, i) => "k" + i);
  const graph = new Relations(), counted = new Counted();
  const setup = initial(kind, ids);
  graph.edit(setup);
  counted.edit(setup);
  let reads = 0;
  for (let i = 0; i < n; i += width) {
    const group = ids.slice(i, i + width);
    const last = i + group.length === n;
    let change: RelationEdit;
    if (kind === "来源") change = { needs: group.map(source => ({ from: "owner", to: "work", source })) };
    else if (kind === "releases") change = { holds: group.map(id => ({ id, source: "insert", remove: true })) };
    else change = { settle: group.map(id => ({ id, ok: true })) };

    const result = graph.edit(change);
    const sample = measure(counted, kind, kind === "来源" ? i : n - i, change);
    assert.deepEqual(sample.result, result);
    reads += sample.reads;

    // 副本和原模块相同只说明探针没有改变结果。另按每组输入核对实际关系。
    switch (kind) {
      case "来源":
        assert(graph.allowed("work"));
        break;
      case "等待":
        assert.deepEqual(result.released, last ? [{ id: "owner", source: "insert" }] : []);
        assert.equal(graph.allowed("owner"), last);
        break;
      case "waiting":
        assert.deepEqual(result.ready, last ? ["owner"] : []);
        assert.equal(graph.waiting("owner"), !last);
        break;
      case "successors":
        assert.deepEqual(new Set(graph.successors("owner")), new Set(ids.slice(i + group.length)));
        break;
      case "holds":
        assert.deepEqual(new Set(result.released), new Set(group.map(source => ({ id: "owner", source }))));
        assert.equal(graph.allowed("owner"), last);
        break;
      case "releases":
        assert.deepEqual(new Set(result.released), new Set(group.map(id => ({ id, source: "insert" }))));
        assert(group.every(id => graph.allowed(id)));
        break;
    }
  }
  assert.deepEqual(counted.snapshot(), graph.snapshot());
  if (kind === "来源") assert.deepEqual(graph.demands("owner").map(row => row.source).sort(), ids.sort());
  if (kind === "releases") graph.edit({ remove: ["owner"] }); // 反查若仍有残留，不能清理。
  assert(!graph.hasHolds);
  return reads;
}

const Counted = await countedModule();
let repeated = 0;
for (const kind of kinds) {
  for (const n of [2, 4, 8, 16]) {
    const separate = exercise(kind, n, 1);
    const together = exercise(kind, n, n);
    repeated += separate + together;
    console.log(kind, { n, separate, together });
  }
}
assert.equal(repeated, 0, "这些局部编辑枚举了旧成员，请复核目标索引的访问路径");
