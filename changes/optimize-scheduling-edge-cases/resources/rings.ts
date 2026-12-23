// 第一组只看单持单等的封闭模型；第二组独立枚举同池不同持有量的归还组合。
import assert from "node:assert/strict";
import { State } from "../../../vendor/scheduler-core/src/state.ts";

function* targets(ids: string[], prefix: string[] = []): Generator<string[]> {
  if (prefix.length === ids.length) {
    yield prefix;
    return;
  }
  for (const id of ids) {
    if (id !== ids[prefix.length]) yield* targets(ids, [...prefix, id]);
  }
}

function compare(n: number) {
  const ids = ["A", "B", "C", "D"].slice(0, n);
  // 每池先留一份余量，保证任意次序都能登记。先不驱动准入，再降额形成待检现场。
  const base = new State({ limits: Object.fromEntries(ids.map(id => [id, 2])) });
  base.edit({ add: ids.map(id => ({ id, uses: { [id]: 1 } })) });
  const tickets = ids.map(id => {
    const ticket = base.select().result;
    assert(ticket && ticket.id === id);
    return ticket;
  });
  const counts = { n, graphs: 0, closes: 0, falseReject: 0, missed: 0, wrongReasons: 0 };
  for (const demands of targets(ids)) {
    // 独立判据：从自己沿唯一的持有者走，最多 n 步。走进别人的环不算自己在环里。
    const next = new Map(ids.map((id, i) => [id, demands[i]]));
    function inRing(start: string) {
      let at = start;
      for (let step = 0; step < n; step++) {
        at = next.get(at)!;
        if (at === start) return true;
      }
      return false;
    }
    const request = (s: State, index: number) => {
      const { id, run } = tickets[index];
      const ticket = s.ticket(id, run);
      assert(ticket);
      return s.queueUsage(ticket, { [demands[index]]: 1 }, id).result.status;
    };
    const late = base.fork();
    for (let i = 1; i < n; i++) assert.equal(request(late, i), "pending");
    const early = late.fork();
    assert.equal(request(early, 0), "pending");
    for (const id of ids) {
      early.setLimit(id, 1);
      late.setLimit(id, 1);
    }
    // A 先登记再降额：所有申请都保留，核对每个原因。
    const reasons = new Map(early.stalledUsages().map(row => [row.id, row.reason]));
    for (const id of ids) {
      if (reasons.get(id) !== (inRing(id) ? "deadlock" : "blocked")) counts.wrongReasons++;
    }
    // A 降额后才登记：任何新增环必经过 A。
    const status = request(late, 0);
    assert(status === "pending" || status === "deadlock");
    counts.graphs++;
    if (inRing("A")) {
      counts.closes++;
      if (status !== "deadlock") counts.missed++;
    } else if (status === "deadlock") counts.falseReject++;
  }
  assert.equal(counts.graphs, (n - 1) ** n);
  return counts;
}

const rows = [2, 3, 4].map(compare);
console.table(rows);
assert(rows.every(row => !row.falseReject && !row.missed && !row.wrongReasons), "登记或诊断与单持单等模型不符");

// 多人持同池 p、都在等唯一的 q。D 持 q 等 p；只有在其他人某种归还组合下，
// 该人的归还能改变 D 是否拿到 p，才算对这条短缺有贡献。仅在小模型里枚举组合。
function compareShares(held: number[]) {
  const capacity = held.reduce((sum, n) => sum + n, 0);
  const base = new State({ limits: { p: 2 * capacity, q: 1 } });
  const owners = held.map((p, i) => ({ id: "H" + i, uses: { p } }));
  base.edit({ add: [...owners, { id: "D", uses: { q: 1 } }] });
  const tickets = owners.map(() => base.select().result!);
  const last = tickets.pop()!;
  const d = base.select().result!;
  for (const ticket of tickets) assert.equal(base.queueUsage(ticket, { q: 1 }, ticket.id).result.status, "pending");
  let checks = 0;
  for (let demand = 1; demand <= capacity; demand++) {
    const late = base.fork();
    assert.equal(late.queueUsage(late.ticket(d.id, d.run)!, { p: demand }, "D").result.status, "pending");
    const early = late.fork();
    early.queueUsage(early.ticket(last.id, last.run)!, { q: 1 }, last.id);
    early.setLimit("p", capacity);
    late.setLimit("p", capacity);
    const reasons = new Map(early.stalledUsages().map(r => [r.id, r.reason]));
    assert.equal(reasons.get("D"), "deadlock");
    for (const [i, amount] of held.entries()) {
      const releases = [0];
      for (const [j, n] of held.entries()) {
        if (i !== j) releases.push(...releases.map(free => free + n));
      }
      const pivotal = releases.some(free => free < demand && free + amount >= demand);
      const id = owners[i].id;
      const context = JSON.stringify({ held, demand, id });
      assert.equal(reasons.get(id), pivotal ? "deadlock" : "blocked", context);
      if (id === last.id) {
        const { result } = late.queueUsage(late.ticket(id, last.run)!, { q: 1 }, id);
        assert.equal(result.status, pivotal ? "deadlock" : "pending", context);
      }
      checks++;
    }
  }
  return checks;
}

let checks = 0;
for (const a of [1, 2, 3, 4]) for (const b of [1, 2, 3, 4]) {
  checks += compareShares([a, b]);
  for (const c of [1, 2, 3, 4]) {
    checks += compareShares([a, b, c]);
    for (const d of [1, 2, 3, 4]) checks += compareShares([a, b, c, d]);
  }
}
console.log("两至四个持有者，各持 1 至 4 份，核对各需求下的短缺贡献：", checks);

// 可选的更强判据：检验能否认出每一种起决定作用的归还组合。
// 这是归因能力的已知边界，和上面两组必须通过的回归分开跑。
if (process.argv.includes("--alternatives")) compareShares([2, 2, 1, 1, 1]);
