import { TriggerDriver, Triggers, type TriggerClock, type TriggerKey, type TriggerObservation,
  type TriggerRecord } from "../vendor/scheduler-core/src/triggers.ts";
import { isStringArray, object, type Json, type Quotas } from "./model.ts";
import { conditions, type Rule } from "./trigger-rules.ts";

// 已由内核判定发生、尚未登记为批次的工作。等待期间不重新选择实现或读取观测值。
type Due = { record: TriggerRecord; versions: Record<string, string>; value?: number };
type Run = TriggerKey & {
  lastId?: string; running?: TriggerRecord; waiting?: Due[]; error?: string;
};
type Change = { source: string; version: number; value: number };
type Host = {
  wake(): void;
  versions(rule: Rule): Record<string, string>;
  stage(rule: Rule, work: Due): { id: string } | "missing" | "invalid";
  // undefined 表示尚未确认结算，包括缺件与可能已外发的调用。
  settled(id: string): { result?: Json } | undefined;
};

function key({ rule, object }: TriggerKey) {
  return JSON.stringify([rule, object]);
}

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validRun(run: unknown): run is Run {
  if (!object(run) || typeof run.rule !== "string" || typeof run.object !== "string"
    || (run.error !== undefined && typeof run.error !== "string")
    || (run.lastId !== undefined && typeof run.lastId !== "string")) return false;
  const matches = (record: unknown) => object(record) && record.rule === run.rule && record.object === run.object
    && natural(record.occurrence) && natural(record.at);
  if (run.running !== undefined && (!run.lastId || !matches(run.running))) return false;
  return run.waiting === undefined || (Array.isArray(run.waiting) && run.waiting.every(work =>
    object(work) && matches(work.record) && object(work.versions) && isStringArray(Object.values(work.versions))
    && (work.value === undefined || typeof work.value === "number" && Number.isFinite(work.value))));
}

function restore(rules: Map<string, Rule>, saved: unknown, legacy: boolean) {
  const original = new Triggers([...rules.values()].flatMap(conditions));
  const disabled = new Set<string>();
  const runs = new Map<string, Run>();
  const changes: Change[] = [];
  if (saved === undefined) {
    // 旧版状态没有自动执行授权，须管理员显式启用。
    if (legacy) for (const rule of rules.keys()) {
      original.setPaused(rule, true);
      disabled.add(rule);
    }
    return { engine: original, dormant: [], disabled, runs, changes };
  }
  if (!object(saved) || !isStringArray(saved.disabled) || !Array.isArray(saved.runs) || !Array.isArray(saved.changes)) {
    throw new Error("触发快照缺少规则状态");
  }
  const prior = Triggers.restore(saved.engine).snapshot();
  const entries = new Map(prior.entries.map(entry => [key(entry.rule), entry]));
  // 未配置的规则只归档，不进入驱动，也不改写管理员设置的暂停状态。
  const dormant = prior.entries.filter(entry => !rules.has(entry.rule.rule));
  const current = original.snapshot();
  current.entries = current.entries.map(entry => entries.get(key(entry.rule)) ?? entry);
  for (const rule of saved.disabled) disabled.add(rule);
  for (const run of saved.runs) {
    if (!validRun(run) || runs.has(key(run)) || !entries.has(key(run))) throw new Error("触发快照轮次不一致");
    const rule = rules.get(run.rule);
    if (rule && run.waiting?.some(work => Object.keys(work.versions).some(action => !rule.actions.includes(action)))) {
      throw new Error("触发待办超出原规则授权范围");
    }
    runs.set(key(run), run);
  }
  for (const change of saved.changes) {
    if (!object(change) || typeof change.source !== "string" || !natural(change.version) || !natural(change.value)) {
      throw new Error("触发快照余量记录不完整");
    }
    changes.push({ source: change.source, version: change.version, value: change.value });
  }
  const engine = Triggers.restore(current);
  for (const rule of disabled) if (rules.has(rule)) engine.setPaused(rule, true);
  return { engine, dormant, disabled, runs, changes };
}

export function createHostTriggers(
  rules: Map<string, Rule>, saved: unknown, legacy: boolean, host: Host, clock?: TriggerClock,
) {
  if (!rules.size && saved === undefined) return;
  const { engine, dormant, disabled, runs, changes } = restore(rules, saved, legacy);
  const driver = new TriggerDriver(host.wake, clock);
  const monitored = new Map<string, number | undefined>();
  function subscriptions() {
    const prior = new Map(monitored);
    monitored.clear();
    for (const { key, when } of rules.values()) {
      if (!disabled.has(key) && when.kind === "threshold" && when.shared) monitored.set(when.source, prior.get(when.source));
    }
  }
  subscriptions();
  let ready = false;
  let closed = false;

  // 仅在额度提交处摘录值。期间若有调用快照，未处理的变化也一起落盘。
  function capture(version: number, available: Quotas, notify = true) {
    if (closed) return;
    const empty = !changes.length;
    for (const [source, prior] of monitored) {
      const value = available[source];
      if (value === prior) continue;
      monitored.set(source, value);
      changes.push({ source, version, value });
    }
    if (ready && notify && empty && changes.length) queueMicrotask(() => {
      if (!closed && changes.length) host.wake();
    });
  }

  function sources(kind: "observe" | "event" | "available", source: string, target?: string): TriggerKey[] {
    const targets: TriggerKey[] = [];
    for (const { key: rule, objects, when } of rules.values()) {
      if (disabled.has(rule) || when.kind === "time" || when.source !== source) continue;
      if ((when.kind === "event" ? "event" : when.shared ? "available" : "observe") !== kind) continue;
      for (const object of objects) if (target === undefined || target === object) targets.push({ rule, object });
    }
    return targets;
  }

  function control(name: string, action: "pause-trigger" | "resume-trigger" | "disable-trigger" | "enable-trigger") {
    const rule = [...rules.values()].find(rule => rule.name === name);
    if (!rule) return false;
    if (action === "disable-trigger") {
      disabled.add(rule.key);
      subscriptions();
    }
    if (action === "enable-trigger") {
      if (!disabled.delete(rule.key)) return true;
      subscriptions();
      if (rule.when.kind === "threshold" && rule.when.shared) monitored.set(rule.when.source, undefined);
    }
    engine.setPaused(rule.key, disabled.has(rule.key) || action === "pause-trigger");
    return true;
  }

  function reconcile(run: Run) {
    if (!run.running || !run.lastId) return;
    const finished = host.settled(run.lastId);
    if (!finished) return;
    const { rule, object: target, at, occurrence } = run.running;
    delete run.running;
    const when = rules.get(rule)?.when;
    if (when?.kind !== "time" || !when.policy) return;
    const next = object(finished.result) ? finished.result.nextAt : undefined;
    const valid = next === null || (natural(next) && next > at);
    if (!valid) run.error = "策略未成功返回晚于本轮的 nextAt 或 null，已停检";
    delete run.waiting;
    engine.plan({ rule, object: target, version: occurrence, at: valid ? next : null });
  }

  // 同步完成整轮变更及普通批次登记，中间不让出执行权；宿主统一保存后才派发。
  function advance(input: TriggerObservation[] = [], recheck = false) {
    const staged: string[] = [];
    if (closed) return staged;
    ready = true; // 原调用已接回，补结算和末次校准只记录，不提前派发。
    const now = clock?.now() ?? Date.now();
    const readyRuns = new Set<Run>();
    function collect(record: TriggerRecord, value?: number) {
      const id = key(record);
      const rule = rules.get(record.rule)!;
      const run = runs.get(id) ?? { rule: record.rule, object: record.object };
      runs.set(id, run);
      const work = { record, value, versions: host.versions(rule) };
      // 只有巡检合并到最新轮；不同事件和越界的原始值逐条保留。
      if (rule.when.kind === "time") run.waiting = [work];
      else (run.waiting ??= []).push(work);
      readyRuns.add(run);
    }
    for (const run of runs.values()) {
      if (run.running) {
        reconcile(run);
        if (!run.running) readyRuns.add(run);
      }
      if (recheck && run.waiting) readyRuns.add(run);
    }
    for (const { source, value, version } of changes) {
      for (const target of sources("available", source)) {
        for (const record of engine.observe({ ...target, at: now, value, version })) collect(record, value);
      }
    }
    changes.length = 0;
    for (const observation of input) {
      for (const record of engine.observe(observation)) collect(record, observation.value);
    }
    for (const record of engine.tick(now)) collect(record);
    // 缺件不创建重试定时器。只在恢复、绑定/启用变化或本对象产生新工作时复核。
    if (!readyRuns.size) return staged;
    const enabled = new Set(engine.snapshot().entries.filter(entry => !entry.paused).map(entry => key(entry.rule)));
    for (const run of readyRuns) {
      if (!run.waiting || run.running || !enabled.has(key(run))) continue;
      const rule = rules.get(run.rule)!;
      let consumed = 0;
      for (const work of run.waiting) {
        const result = host.stage(rule, work);
        if (result === "missing") {
          run.error = "等待原绑定恢复，未派发";
          break;
        }
        consumed++;
        if (result === "invalid") {
          run.error = "提交预检失败，请核对规则、已激活动作及额度";
          continue;
        }
        run.lastId = result.id;
        if (rule.when.kind === "time") run.running = work.record;
        delete run.error;
        staged.push(result.id);
      }
      run.waiting.splice(0, consumed);
      if (!run.waiting.length) delete run.waiting;
    }
    return staged;
  }

  return {
    sources, control, advance,
    onAvailable: [...rules.values()].some(({ when }) => when.kind === "threshold" && when.shared) ? capture : undefined,
    arm() { driver.arm(engine.next()); },
    close() {
      closed = true;
      driver.close();
    },
    snapshot() {
      const state = engine.snapshot();
      state.entries.push(...dormant);
      return { engine: state, disabled: [...disabled], runs: [...runs.values()], changes };
    },
    inspect() {
      return engine.snapshot().entries.flatMap(({ rule, paused, occurrence, next }) => {
        const spec = rules.get(rule.rule);
        if (!spec) return [];
        const run = runs.get(key(rule));
        return [{ name: spec.name, object: rule.object, enabled: !disabled.has(rule.rule), paused, occurrence, next,
          lastId: run?.lastId, pending: run?.waiting?.[0].record.at, error: run?.error }];
      });
    },
  };
}
