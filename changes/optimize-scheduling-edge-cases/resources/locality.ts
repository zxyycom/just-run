// 只给本进程的 State / UsageQueue 副本插桩；原模块执行相同输入作行为对照。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { State, type Ticket, type Uses } from "../../../vendor/scheduler-core/src/state.ts";

type Reads = { residents: number; holders: number; pools: number };
async function measuredModules() {
  const state = import.meta.resolve("../../../vendor/scheduler-core/src/state.ts") + "?locality";
  const queue = new URL("./queue.ts?locality", state).href;
  const hooks = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== state && url !== queue) return result;
    assert(result.source);
    let source = typeof result.source === "string" ? result.source : new TextDecoder().decode(result.source);
    function replace(site: string, value: string) {
      assert.equal(source.split(site).length, 2, site + " 计数位置变化，请复核");
      source = source.replace(site, value);
    }
    if (url === state) replace('RegistrationChange } from "./queue.ts"', 'RegistrationChange } from "./queue.ts?locality"');
    else {
      source += `
        export const reads = { residents: 0, holders: 0, pools: 0 };
        export function* visit(key, rows) {
          for (const row of rows) { reads[key]++; yield row; }
        }
      `;
      replace("of this.residents) this.#account", 'of visit("residents", this.residents)) this.#account');
      replace("of this.#holders) consider", 'of visit("holders", this.#holders)) consider');
      replace("new Map(this.#waitingUnits)", 'new Map(visit("pools", this.#waitingUnits))');
    }
    return { ...result, source };
  } });
  try {
    const { State: Counted }: { State: typeof State } = await import(state);
    assert.notEqual(Counted, State);
    const { reads, visit }: { reads: Reads; visit(key: keyof Reads, rows: number[]): Iterable<number> } = await import(queue);
    for (const key of ["residents", "holders", "pools"] as const) {
      assert.deepEqual([...visit(key, [1, 2])], [1, 2]);
      assert.equal(reads[key], 2);
    }
    return { Counted, reads };
  } finally {
    hooks.deregister();
  }
}

const { Counted, reads } = await measuredModules();
function mark(s: State) {
  const { residents, holders, pools } = reads;
  const checks = s.admissionChecks;
  return () => ({
    checks: s.admissionChecks - checks, residents: reads.residents - residents,
    holders: reads.holders - holders, pools: reads.pools - pools,
  });
}

type Case = { groups: number; disks: number; resident: "none" | "disk" | "C"; gpu: 1 | 2; rounds: number };
function run(Core: typeof State, { groups, disks, resident, gpu, rounds }: Case) {
  const keys = Array.from({ length: groups }, (_, i) => ({ cpu: "cpu" + i, gpu: "gpu" + i }));
  const limits: Record<string, number> = { disk: 16 };
  for (const pair of keys) {
    limits[pair.cpu] = 1;
    limits[pair.gpu] = gpu;
  }
  const s = new Core({ limits });
  function start(id: string, uses: Uses) {
    s.add({ id, uses });
    const ticket = s.admit().result;
    assert(ticket && !("requestId" in ticket) && ticket.id === id);
    return ticket;
  }
  const idle = Array.from({ length: disks }, (_, i) => start("disk" + i, { disk: 1 }));
  if (resident === "disk") for (const ticket of idle) s.setResident(ticket, true);
  const acceptB = gpu === 2 && resident !== "C";
  const phases = [];
  for (let round = 0; round < rounds; round++) {
    const starts = mark(s);
    const batch = keys.map(({ cpu, gpu: pool }, i) => {
      const id = round + ":" + i;
      const a = start("A" + id, { [pool]: 1 });
      const b = start("B" + id, { [cpu]: 1 });
      const c = gpu === 2 ? start("C" + id, { [pool]: 1 }) : null;
      if (c && resident === "C") s.setResident(c, true);
      return { a, b, c, cpu, pool };
    });
    const startCost = starts();
    const first = mark(s);
    const aRows = batch.map(({ a, cpu }) => s.queueUsage(a, { [cpu]: 1 }, "ask:" + a.id));
    const aCost = first();
    const second = mark(s);
    const bRows = batch.map(({ b, pool }) => s.queueUsage(b, { [pool]: 1 }, "ask:" + b.id));
    const bCost = second();
    for (const [i, { a, b, cpu, pool }] of batch.entries()) {
      assert.equal(aRows[i].result.status, "pending");
      assert.deepEqual(s.get(a.id)?.task.uses, { [pool]: 1 });
      const { result, delta } = bRows[i];
      assert.equal(result.status, acceptB ? "pending" : "deadlock");
      assert.equal(!!delta, acceptB);
      if (!acceptB) assert.equal(s.queuedUsage("ask:" + b.id), null);
      assert.deepEqual(s.get(b.id)?.task.uses, { [cpu]: 1 });
    }

    const drain = mark(s);
    function grant(ticket: Ticket, pool: string) {
      const row = s.admit().result;
      assert.deepEqual(row, { ...ticket, requestId: "ask:" + ticket.id, uses: { [pool]: 1 }, status: "granted" });
      assert.deepEqual(s.get(ticket.id)?.task.uses, { [pool]: 1 });
    }
    assert.equal(s.admit().delta, null);
    for (const { a, b, c, cpu, pool } of batch) {
      if (c) assert(s.settle(c).result);
      if (acceptB) grant(b, pool);
      else assert(s.settle(b).result);
      grant(a, cpu);
      if (acceptB) assert(s.settle(b).result);
      assert(s.settle(a).result);
      assert.equal(s.admit().delta, null);
      s.cleanup(c ? [a.id, b.id, c.id] : [a.id, b.id]);
    }
    phases.push({ startCost, aCost, bCost, drainCost: drain() });

    // 核对留存的查询和快照在计数窗外。清理后只剩闲置票和退役编号。
    assert.equal(s.count(), disks);
    assert.equal(s.pendingUsageCount, 0);
    const { quotas, running } = s.usage();
    assert.equal(running, disks);
    for (const [name, quota] of Object.entries(quotas)) assert.equal(quota.used, name === "disk" ? disks : 0);
    const { queue, admission, retired } = s.snapshot();
    assert.deepEqual(admission, []);
    assert.deepEqual(queue?.residents, resident === "disk" ? idle.map(t => t.id) : []);
    assert.deepEqual(queue?.requests, []);
    assert.equal(retired.length, (round + 1) * groups * (gpu === 2 ? 3 : 2));
    assert.equal(queue?.retired.length, (round + 1) * groups * (acceptB ? 2 : 1));
  }
  for (const ticket of idle) assert(s.settle(ticket).result);
  s.cleanup(idle.map(t => t.id));
  assert.equal(s.count(), 0);
  assert.equal(s.usage().quotas.disk.used, 0);
  // 两次执行的 run 含独立 UUID，最终校验和及历史身份也不同。
  const { checksum, identity, ...final } = s.snapshot();
  assert.deepEqual(final.queue?.residents, []);
  return { phases, final };
}

function measure(input: Case) {
  const before = { ...reads };
  const original = run(State, input);
  assert.deepEqual(reads, before, "原模块也被计数");
  const measured = run(Counted, input);
  assert.deepEqual(measured.final, original.final);
  return measured.phases;
}

const sizes = [1, 2, 4, 8, 16];
const short = [];
for (const disks of sizes) {
  const rounds = measure({ groups: 1, disks, resident: "disk", gpu: 2, rounds: 3 });
  for (const [i, { startCost, aCost, bCost, drainCost }] of rounds.entries()) {
    short.push({ disks, round: i + 1, starts: startCost.checks, startReads: startCost.residents,
      aReads: aCost.residents, bReads: bCost.residents, holders: bCost.holders, pools: bCost.pools,
      drain: drainCost.checks, drainReads: drainCost.residents });
  }
}
console.table(short);

const independent = [];
for (const groups of sizes) {
  for (const gpu of [2, 1] as const) {
    for (const resident of ["none", "disk"] as const) {
      const [{ bCost }] = measure({ groups, disks: 1, resident, gpu, rounds: 1 });
      independent.push({ groups, gpu, resident, ...bCost });
    }
  }
}
// 不能一律忽略常驻票：改为 C 常驻，另一份 GPU 不再可假设归还。
measure({ groups: 1, disks: 1, resident: "C", gpu: 2, rounds: 1 });
console.table(independent);
