// 只检验求解范围。两边共用小规模全扫消除器，不引用调度内核，不模拟真实派发。
import assert from "node:assert/strict";

type Amounts = Record<string, number>;
type Request = { id: string; held: Amounts; increase: Amounts; holder: boolean; paused: boolean };
type Mode = "current" | "cycles";

function request(id: string, held: Amounts, increase: Amounts, paused = false): Request {
  return { id, held, increase, holder: Object.keys(held).length > 0, paused };
}

function index(limits: Amounts) {
  const pools = Object.fromEntries(Object.entries(limits).map(([key, limit]) => {
    const pool = { limit, fixed: 0, total: 0, owners: new Set<Request>(), requesters: new Set<Request>() };
    return [key, pool] as const;
  }));
  let writes = 0;
  function change(row: Request, sign: 1 | -1) {
    for (const [key, amount] of Object.entries(row.held)) {
      const pool = pools[key];
      pool.total += sign * amount;
      if (sign > 0) pool.owners.add(row);
      else assert(pool.owners.delete(row));
      writes += 2;
    }
    for (const key of Object.keys(row.increase)) {
      if (sign > 0) pools[key].requesters.add(row);
      else assert(pools[key].requesters.delete(row));
      writes++;
    }
  }
  function resident(key: string, delta: number) {
    pools[key].fixed += delta;
    writes++;
  }
  return { pools, change, resident, writes: () => writes };
}
type Pools = ReturnType<typeof index>["pools"];

// 先看被问到的申请。消除只会降低 total，已经够用的池永远不必展开。
function scope(pools: Pools, roots: Request[], mode: Mode) {
  const rows = new Set(roots);
  const expanded = new Set<string>();
  let visits = 0;
  for (const row of rows) {
    if (mode === "current" && row.paused) continue;
    for (const [key, need] of Object.entries(row.increase)) {
      const pool = pools[key];
      const maxHeld = pool.limit - pool.fixed - need;
      const threshold = mode === "cycles" ? Math.max(maxHeld, row.held[key] ?? 0) : maxHeld;
      if (pool.total <= threshold || expanded.has(key)) continue;
      expanded.add(key);
      for (const owner of pool.owners) {
        rows.add(owner);
        visits++;
      }
    }
  }
  return { rows, visits };
}

// 慢速参照：每轮从原票重算占用，整轮剔除能完成的申请，不读取任何等待索引。
// 返回停滞票、每条真短缺及该池全部剩余持有者；暂停原因用空表表示。
function solve(pools: Pools, input: Iterable<Request>, mode: Mode) {
  let rows = [...input];
  for (;;) {
    const totals: Amounts = {};
    for (const row of rows) {
      for (const [key, amount] of Object.entries(row.held)) totals[key] = (totals[key] ?? 0) + amount;
    }
    const stuck = new Map<Request, Map<string, Amounts>>();
    for (const row of rows) {
      const shortages = new Map<string, Amounts>();
      if (mode === "current" && row.paused) {
        stuck.set(row, shortages);
        continue;
      }
      for (const [key, need] of Object.entries(row.increase)) {
        const { limit, fixed } = pools[key];
        const total = totals[key] ?? 0;
        if (total + fixed + need <= limit) continue;
        if (mode === "cycles" && total === (row.held[key] ?? 0)) continue;
        const owners: Amounts = {};
        for (const owner of rows) if (owner.held[key]) owners[owner.id] = owner.held[key];
        shortages.set(key, owners);
      }
      if (shortages.size) stuck.set(row, shortages);
    }
    if (stuck.size === rows.length) return stuck;
    rows = [...stuck.keys()];
  }
}

// 旧增量还要问：只归还候选原占用，能否让另一张仍停滞的持有票满足全部需求？
function replayRoots(pools: Pools, candidate: Request) {
  const roots = new Set([candidate]);
  for (const key of Object.keys(candidate.held)) {
    for (const row of pools[key].requesters) if (row.holder) roots.add(row);
  }
  return [...roots];
}

function rescued(pools: Pools, candidate: Request, stuck: ReturnType<typeof solve>) {
  const ids = new Set<string>();
  for (const [row, shortages] of stuck) {
    if (row === candidate || !row.holder) continue;
    if ([...shortages].every(([key, owners]) => {
      const left = Object.values(owners).reduce((a, b) => a + b, 0) - (candidate.held[key] ?? 0);
      return left === (row.held[key] ?? 0) || left + pools[key].fixed + row.increase[key] <= pools[key].limit;
    })) ids.add(row.id);
  }
  return ids;
}

function compare(pools: Pools, input: Request[]) {
  for (const mode of ["current", "cycles"] as const) {
    const full = solve(pools, input, mode);
    function check(roots: Request[]) {
      const { rows } = scope(pools, roots, mode);
      const local = solve(pools, rows, mode);
      for (const row of rows) assert.deepEqual(local.get(row), full.get(row));
      return local;
    }
    check(input.slice(0, 2));
    for (const row of input) {
      check([row]);
      if (mode === "cycles" && full.has(row)) {
        const replay = check(replayRoots(pools, row));
        assert.deepEqual(rescued(pools, row, replay), rescued(pools, row, full));
      }
    }
  }
}

// 含降额后的欠账、不同持有量、自持、空手、多池、纯归还、暂停和常驻。
const shapes: [Amounts, Amounts, boolean?][] = [
  [{ p: 1 }, { q: 1 }], [{ q: 1 }, { p: 1 }], [{ p: 2 }, { q: 2 }],
  [{ p: 1 }, { p: 1 }], [{ q: 1 }, { p: 1, q: 1 }], [{ p: 1, q: 1 }, { p: 1 }],
  [{}, { p: 1 }], [{ p: 1 }, {}], [{ q: 1 }, {}, true], [{ q: 1 }, { p: 2 }, true],
];
let cases = 0;
for (const a of shapes) for (const b of shapes) for (const c of shapes) {
  const rows = [request("a", ...a), request("b", ...b), request("c", ...c)];
  const graph = index({ p: 2, q: 2 });
  for (const row of rows) graph.change(row, 1);
  for (const limit of [2, 3]) {
    graph.pools.p.limit = limit;
    for (const delta of [1, -1]) {
      graph.resident("p", delta);
      compare(graph.pools, rows);
      cases++;
    }
  }
}
console.log("三票状态对照", cases);

// 第三张普通运行票把 1p 等量交给常驻：池总占用不变，原有两票却从可推进变为互等。
{
  const a = request("A", { p: 1 }, { q: 1 });
  const b = request("B", { q: 1 }, { p: 1 }, true);
  const graph = index({ p: 2, q: 1 });
  for (const row of [a, b]) graph.change(row, 1);
  const { pools } = graph;
  assert.equal(solve(pools, [a, b], "current").size, 2);
  assert.equal(solve(pools, [a, b], "cycles").size, 0);
  b.paused = false;
  assert.equal(solve(pools, [a, b], "current").size, 0);
  graph.resident("p", 1);
  assert.equal(solve(pools, [a, b], "cycles").size, 2);
  compare(pools, [a, b]);
  graph.resident("p", -1);
  assert.equal(solve(pools, [a, b], "cycles").size, 0);
}

// D 同时缺旧环的 a 和 C 的 c；归还 C 不能放行 D，但能放行环外持有者 E。
{
  const c = request("C", { c: 1 }, { d: 1 });
  const e = request("E", { e: 1 }, { c: 1 });
  const rows = [
    request("A", { a: 1 }, { b: 1 }), request("B", { b: 1 }, { a: 1 }),
    c, request("D", { d: 1 }, { c: 1, a: 1 }), e, request("F", {}, { c: 1 }),
  ];
  const graph = index({ a: 1, b: 1, c: 1, d: 1, e: 1 });
  for (const row of rows) graph.change(row, 1);
  const { pools } = graph;
  const forward = scope(pools, [c], "cycles").rows;
  assert(!forward.has(e));
  // C、E 的上游重叠。以两者为根，只查一次 a、b、c、d 四个池的持有者。
  assert.equal(scope(pools, [c, e], "cycles").visits, 4);
  assert.equal(rescued(pools, c, solve(pools, forward, "cycles")).size, 0);
  assert.deepEqual(rescued(pools, c, solve(pools, rows, "cycles")), new Set(["E"]));
  compare(pools, rows);
  graph.change(e, -1);
  assert(!replayRoots(pools, c).includes(e));
  compare(pools, rows.filter(row => row !== e));
}

// 只数选择求解域、维护索引的工作。全量、局部均逐次计入候选本人。
function cost(n: number, kind: "独立闭环" | "有出口及无关常驻" | "共享紧池") {
  const open = kind === "有出口及无关常驻";
  const shared = kind === "共享紧池";
  const limits: Amounts = { disk: 1 };
  const first: Request[] = [], last: Request[] = [];
  for (let i = 0; i < n; i++) {
    const gpu = shared ? "gpu" : "gpu" + i, cpu = shared ? "cpu" : "cpu" + i;
    limits[gpu] = shared ? n : open ? 2 : 1;
    limits[cpu] = shared ? n : 1;
    first.push(request("A" + i, { [gpu]: 1 }, { [cpu]: limits[cpu] }));
    last.push(request("B" + i, { [cpu]: 1 }, { [gpu]: 1 }));
  }
  const graph = index(limits);
  if (open) graph.resident("disk", 1);
  const rows = new Set(first);
  for (const row of rows) graph.change(row, 1);
  let full = 0, local = 0, owners = 0;
  for (const row of last) {
    graph.change(row, 1);
    rows.add(row);
    const part = scope(graph.pools, [row], "cycles");
    full += rows.size;
    local += part.rows.size;
    owners += part.visits;
    const result = solve(graph.pools, part.rows, "cycles");
    assert.equal(result.has(row), !open);
    assert.deepEqual(result.get(row), solve(graph.pools, rows, "cycles").get(row));
    if (!open) {
      rows.delete(row);
      graph.change(row, -1);
    }
  }
  assert.equal(local, shared ? n * (n + 1) : open ? n : 2 * n);
  return { kind, n, full, local, owners, writes: graph.writes() };
}
console.table([2, 4, 8, 16].flatMap(n => [cost(n, "独立闭环"), cost(n, "有出口及无关常驻"), cost(n, "共享紧池")]));
