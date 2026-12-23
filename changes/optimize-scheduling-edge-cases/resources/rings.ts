// 只适用于每池一份、唯一持有者、每张票只等另一池的封闭模型。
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
