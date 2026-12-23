import assert from "node:assert/strict";
import { State, type Task } from "../../../vendor/scheduler-core/src/state.ts";
import { loadCore } from "./registration-baseline.ts";

function empty() {
  return {
    calls: 0, simulations: 0, inputs: 0, owners: 0, copies: 0, returns: 0,
    totals: 0, members: 0, fixed: 0, held: [] as string[],
  };
}
type Meter = ReturnType<typeof empty> & { sizes?: () => number[] };

async function counted(version: "219cf0d" | "working") {
  return await loadCore(version, (file, source) => {
    if (file === "state.ts") return source + '\nexport { work } from "./queue.ts";';
    if (file !== "queue.ts") return source;
    function after(site: string, counter: string) {
      assert.equal(source.split(site).length, 2, "请复核计数位置：" + site);
      source = source.replace(site, site + " " + counter);
    }
    after("const need = increases(held, target);", "work.calls++;");
    after("const remaining = new Map<string, number>();", "work.simulations++;");
    after("#held(id: string) {", "work.held.push(id);");
    after("held.set(key, total);", "work.returns++;");
    if (version === "219cf0d") {
      after("const consider = (id: string, need: Uses) => {", "work.inputs++;");
      after("const held = new Map(this.#waitingUnits);", "work.copies += held.size;");
      after("const total = (totals.get(key) ?? 0) + sign * amount;", "if (totals === this.#waitingUnits) work.totals++;");
    } else {
      after("for (const [id, need] of scope ?? this.#holders) {", "work.inputs++;");
      after("if (scope) for (const owner of this.#waiting.get(key)?.owners ?? []) {", "work.owners++;");
      after("pool.total += amount;", "work.totals++;");
      after("pool.total -= amount;", "work.totals++;");
      after("pool.owners.add(id);", "work.members++;");
      after("pool.owners.delete(id);", "work.members++;");
      after("const total = (this.#residentUnits.get(key) ?? 0) + sign * amount;", "work.fixed++;");
      after("this.#suspended = suspended;", "work.sizes = () => [this.#waiting.size, this.#residentUnits.size];");
    }
    return source + "\nexport const work = " + JSON.stringify(empty()) + ";";
  }) as { State: typeof State; work: Meter };
}

type Shape = "独立环" | "有出口" | "共享紧池" | "可归还";
function fixture(shape: Shape, n: number) {
  const shared = shape === "共享紧池", open = shape === "有出口" || shape === "可归还";
  const limits: Record<string, number> = {};
  const add: Task[] = [];
  const groups = Array.from({ length: n }, (_, i) => {
    const cpu = shared ? "cpu" : "cpu" + i, gpu = shared ? "gpu" : "gpu" + i;
    limits[cpu] = shared ? n : 1;
    limits[gpu] = shared ? n : open ? 2 : 1;
    const a = "A" + i, b = "B" + i, c = "C" + i;
    add.push({ id: a, uses: { [gpu]: 1 } }, { id: b, uses: { [cpu]: 1 } });
    if (open) add.push({ id: c, uses: { [gpu]: 1 } });
    return { a, b, c, cpu, gpu };
  });
  if (shape === "有出口") {
    limits.disk = 1;
    add.push({ id: "disk", uses: { disk: 1 } });
  }
  if (shape === "可归还") limits.io = 1;
  const s = new State({ limits });
  s.edit({ add });
  for (const { id } of add) assert.equal(s.select().result?.id, id);
  return { shape, open, groups, seed: s.snapshot() };
}

function run({ State: Core, work }: { State: typeof State; work: Meter }, input: ReturnType<typeof fixture>) {
  const { shape, open, groups, seed } = input;
  let s = Core.restore(seed);
  const ticket = (id: string) => s.ticket(id, s.get(id)!.run!)!;
  function take() {
    const sample = { ...work };
    Object.assign(work, empty());
    return sample;
  }
  if (shape === "有出口") s.setResident(ticket("disk"), true);
  for (const { a, cpu } of groups) {
    assert.equal(s.queueUsage(ticket(a), { [cpu]: seed.limits[cpu] }, a).result.status, "pending");
  }
  if (shape === "可归还") assert.equal(s.queueUsage(ticket("C0"), { io: 1 }, "C0").result.status, "pending");
  const setup = take();
  const before = s.snapshot();
  for (const { a, b, c, gpu } of groups) {
    const start = work.held.length;
    const { result, delta } = s.queueUsage(ticket(b), { [gpu]: 1 }, b);
    assert.equal(result.status, open ? "pending" : "deadlock");
    assert.equal(!!delta, open);
    if (work.sizes && shape !== "共享紧池") {
      const touched = work.held.slice(start);
      assert(touched.includes(b) && touched.every(id => id === a || id === b || id === c), b + " 原占用读取范围不符");
    }
  }
  const registration = take();
  const pending = s.snapshot();
  if (!open) {
    assert.deepEqual(pending, before);
    assert.equal(registration.totals + registration.members + registration.fixed, 0);
  }
  const retained = work.sizes?.();
  s = Core.restore(pending);
  const rebuild = take();
  assert.deepEqual(s.snapshot(), pending);
  assert.deepEqual(work.sizes?.(), retained);

  for (const { b, c } of groups) {
    if (!open) assert(s.settle(ticket(b)).result);
    else if (shape === "有出口") assert(s.settle(ticket(c)).result);
  }
  const order = groups.flatMap(({ a, b, c }) => shape === "可归还" ? [c, b, a] : open ? [b, a] : [a]);
  for (const id of order) {
    assert.equal(s.admit().result?.id, id);
    assert(s.settle(ticket(id)).result);
  }
  if (shape === "有出口") assert(s.settle(ticket("disk")).result);
  s.cleanup(seed.tasks.map(row => row.task.id));
  const cleanup = take();
  assert.equal(s.pendingUsageCount, 0);
  assert(Object.values(s.usage().quotas).every(pool => pool.used === 0));
  if (work.sizes) assert.deepEqual(work.sizes(), [0, 0]);
  return { snapshots: [pending, s.snapshot()], setup, registration, rebuild, cleanup, retained };
}

const baseline = await counted("219cf0d"), candidate = await counted("working");
function measure(shape: Shape, n: number) {
  const input = fixture(shape, n);
  const old = run(baseline, input), next = run(candidate, input);
  assert.deepEqual(next.snapshots, old.snapshots);
  assert.deepEqual(next.snapshots, run({ State, work: empty() }, input).snapshots);
  const b = old.registration, c = next.registration;
  assert.equal(b.calls, n);
  assert.equal(c.calls, n);
  assert(candidate.work.sizes);
  if (shape === "独立环") assert(c.inputs > 0 && c.inputs <= 2 * n && c.owners <= n);
  if (shape === "有出口") assert(c.inputs <= 2 * n && c.owners <= n);
  if (shape === "可归还") assert(c.returns > 0 && c.owners > 0, "未观察到反查和模拟归还");
  const phases = [next.setup, c, next.rebuild, next.cleanup];
  assert.deepEqual(phases.map(p => p.totals), [old.setup, b, old.rebuild, old.cleanup].map(p => p.totals));
  return {
    shape, n, simulations: b.simulations + "/" + c.simulations, old: b.inputs, now: c.inputs,
    owners: c.owners, copies: b.copies, oldReturns: b.returns, returns: c.returns,
    oldResidents: b.held.filter(id => id === "disk").length,
    totals: phases.map(p => p.totals).join("/"), members: phases.map(p => p.members).join("/"),
    fixed: phases.map(p => p.fixed).join("/"), pools: next.retained?.join("/"),
  };
}

const rows = [1, 2, 4, 8, 16].flatMap(n => [measure("独立环", n), measure("有出口", n), measure("共享紧池", n)]);
console.table([...rows, measure("可归还", 1)]);
