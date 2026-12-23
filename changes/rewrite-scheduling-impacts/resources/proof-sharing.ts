import assert from "node:assert/strict";
import { State } from "../../../vendor/scheduler-core/src/state.ts";

// h 个贡献者都要 p 个池各 1 份，每池余量 h。w 人各增 1 份，分布在 g 个池。
// 输入已给出去重后的事实及贡献者身份；这里只测宿主匹配、通知、拆除。
type Shape = { p: number; h: number; g: number; w: number };
function sample({ p, h, g, w }: Shape, byOwner: boolean, byPool: boolean, cancel: boolean) {
  const pools = Array.from({ length: p }, (_, i) => "pool:" + i);
  const claims = Array.from({ length: h }, (_, i) => "claim:" + i);
  const facts = [...pools, ...claims];
  const up = new Map<string, Set<string>>(), down = new Map<string, Set<string>>();
  let built = 0, probes = 0, walked = 0, cleared = 0, last = 0;
  function link(from: string, to: string) {
    if (!up.has(to)) up.set(to, new Set());
    if (!down.has(from)) down.set(from, new Set());
    up.get(to)!.add(from);
    down.get(from)!.add(to);
    built++;
  }
  function known(id: string) { probes++; return up.has(id); }
  for (let i = 0; i < w; i++) {
    const waiter = "wait:" + i, target = byPool ? "group:" + i % g : waiter;
    if (byPool) {
      link(target, waiter);
      if (known(target)) continue;
    }
    if (!byOwner) {
      for (const key of facts) link(key, target);
    } else for (const id of claims) {
      const owner = "owner:" + id;
      if (!known(owner)) {
        link(id, owner);
        for (const key of pools) link(key, owner);
      }
      link(owner, target);
    }
  }
  const live = (index: typeof up) => Array.from(index.values()).reduce((n, rows) => n + rows.size, 0);
  assert.equal(live(up), built);
  assert.equal(live(down), built);
  function leave(id: string) {
    for (const source of up.get(id)!) {
      cleared++;
      const children = down.get(source)!;
      assert(children.delete(id));
      if (children.size) continue;
      down.delete(source);
      if (up.has(source)) leave(source);
    }
    up.delete(id);
  }
  const notified = new Set<string>();
  function invalidate(key: string) {
    for (const child of down.get(key) ?? []) {
      walked++;
      if (!child.startsWith("wait:")) invalidate(child);
      else {
        assert(!notified.has(child));
        leave(child);
        notified.add(child);
      }
    }
  }
  invalidate("disk");
  assert.equal(walked, 0);
  if (cancel) for (let i = 0; i < w; i++) {
    const before = cleared;
    leave("wait:" + i);
    last = cleared - before;
  }
  invalidate(claims[0]);
  invalidate(pools[0]);
  assert.equal(notified.size, cancel ? 0 : w);
  assert.equal(up.size + down.size, 0);
  assert.equal(cleared, built);
  return { built, probes, walked, cleared, last };
}

const rows = [];
for (const n of [1, 2, 4, 8, 16]) {
  for (const shape of [
    { p: n, g: n, h: 1, w: n }, { p: n, g: 1, h: 1, w: n },
    { p: 1, g: 1, h: n, w: n }, { p: n, g: n, h: n, w: n },
  ]) {
    for (const owner of [false, true]) for (const pool of [false, true]) {
      const hit = sample(shape, owner, pool, false);
      const { last } = sample(shape, owner, pool, true);
      if (n === 1 || n === 8) rows.push({ ...shape, owner, pool, ...hit, last });
    }
    if (n === 1) break;
  }
}
console.table(rows);

// 同池的旧证据不一定足以解释后来更小的目标。真实内核中只撤 D，B 仍受阻而 E 已获准。
const s = new State({ limits: { gpu: 2, disk: 1 } }, "host");
const [a, b, d, e] = ["A", "B", "D", "E"].map(id => {
  s.add({ id });
  const ticket = s.select().result;
  assert(ticket?.id === id);
  return ticket;
});
s.queueUsage(a, { gpu: 1 }, "A");
const first = s.setUsage(b, { gpu: 2 }).result;
assert(!first.ok && first.reasons[0].queued === 1);
s.setLimit("disk", 2);
assert.deepEqual(s.setUsage(b, { gpu: 2 }).result, first);
s.queueUsage(d, { gpu: 1 }, "D");
const later = s.setUsage(e, { gpu: 1 }).result;
assert(!later.ok && later.reasons[0].queued === 2);
assert.equal(s.cancelUsage("D").result?.status, "cancelled");
assert(!s.setUsage(b, { gpu: 2 }).result.ok);
assert(s.setUsage(e, { gpu: 1 }).result.ok);
