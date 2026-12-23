// 第一组只看单持单等的封闭模型；第二组独立枚举同池不同持有量的归还组合。
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { State, type Ticket, type Uses } from "../../../vendor/scheduler-core/src/state.ts";

const { values } = parseArgs({ options: { alternatives: { type: "boolean" } } });

function select(state: State, id: string) {
  const ticket = state.select().result;
  assert(ticket);
  assert.equal(ticket.id, id);
  return ticket;
}

// fork 只沿用执行身份；登记必须拿到所在分支的原票。
function request(state: State, { id, run }: Ticket, uses: Uses) {
  const ticket = state.ticket(id, run);
  assert(ticket, id);
  return state.queueUsage(ticket, uses, id).result.status;
}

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
  const tickets = ids.map(id => select(base, id));
  const counts = { n, graphs: 0, closes: 0, falseReject: 0, missed: 0, wrongReasons: 0 };
  for (const demands of targets(ids)) {
    // 独立判据：从自己沿唯一的持有者走，最多 n 步。走进别人的环不算自己在环里。
    const next = new Map(ids.map((id, i) => [id, demands[i]]));
    function inRing(start: string) {
      let at = start;
      for (let step = 0; step < n; step++) {
        const owner = next.get(at);
        assert(owner);
        at = owner;
        if (at === start) return true;
      }
      return false;
    }
    const ask = (state: State, i: number) => request(state, tickets[i], { [demands[i]]: 1 });
    const late = base.fork();
    for (let i = 1; i < n; i++) assert.equal(ask(late, i), "pending");
    const early = late.fork();
    assert.equal(ask(early, 0), "pending");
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
    const status = ask(late, 0);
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

// 枚举除本人外的整票归还组合。本人加入后能让余量从不够变为够，才对短缺有贡献。
function pivotal(held: number[], owner: number, demand: number) {
  const releases = [0];
  for (const [i, amount] of held.entries()) {
    if (i !== owner) releases.push(...releases.map(free => free + amount));
  }
  return releases.some(free => free < demand && free + held[owner] >= demand);
}

// 多人持同池 p、都在等唯一的 q。D 持 q 等 p。只改变最后一张持有票的登记时机。
function compareShares(held: number[], demands?: number[]) {
  const capacity = held.reduce((sum, n) => sum + n, 0);
  const base = new State({ limits: { p: 2 * capacity, q: 1 } });
  const owners = held.map((p, i) => ({ id: "H" + i, uses: { p } }));
  base.edit({ add: [...owners, { id: "D", uses: { q: 1 } }] });
  const tickets = owners.map(({ id }) => select(base, id));
  const last = tickets[tickets.length - 1];
  const d = select(base, "D");
  for (const ticket of tickets.slice(0, -1)) assert.equal(request(base, ticket, { q: 1 }), "pending");
  const targets = demands ?? Array.from({ length: capacity }, (_, i) => i + 1);
  for (const demand of targets) {
    const late = base.fork();
    assert.equal(request(late, d, { p: demand }), "pending");
    const early = late.fork();
    assert.equal(request(early, last, { q: 1 }), "pending");
    early.setLimit("p", capacity);
    late.setLimit("p", capacity);
    const earlyReasons = Object.fromEntries(early.stalledUsages().map(row => [row.id, row.reason] as const));
    const lateStatus = request(late, last, { q: 1 });
    const expected = Object.fromEntries(owners.map(({ id }, i) =>
      [id, pivotal(held, i, demand) ? "deadlock" : "blocked"] as const));
    assert.deepEqual({ earlyReasons, lateStatus }, {
      earlyReasons: { D: "deadlock", ...expected },
      lateStatus: expected[last.id] === "deadlock" ? "deadlock" : "pending",
    }, JSON.stringify({ held, demand, last: last.id }));
  }
  return held.length * targets.length;
}

function* holdings(prefix: number[] = []): Generator<number[]> {
  if (prefix.length >= 2) yield prefix;
  if (prefix.length === 4) return;
  for (const amount of [1, 2, 3, 4]) yield* holdings([...prefix, amount]);
}

if (values.alternatives) {
  // 单独检验更强的穷尽归因假设，不是同步登记的契约。2+1 不够，再加任意另一份 1 即可。
  compareShares([2, 2, 1, 1, 1], [4]);
} else {
  const rows = [2, 3, 4].map(compare);
  console.table(rows);
  assert(rows.every(row => !row.falseReject && !row.missed && !row.wrongReasons), "登记或诊断与单持单等模型不符");

  let checks = 0;
  for (const held of holdings()) checks += compareShares(held);
  console.log("两至四个持有者，各持 1 至 4 份，核对各需求下的短缺贡献：", checks);
}
