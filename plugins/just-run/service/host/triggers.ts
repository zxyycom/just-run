import { isDeepStrictEqual } from "node:util";
import { TriggerDriver, Triggers, type TriggerClock, type TriggerKey, type TriggerObservation,
  type TriggerRecord, type TriggerSnapshot } from "../../../../vendor/scheduler-core/src/triggers.ts";
import type { Versions } from "../state/catalog.ts";
import { isStringArray, object, type Json, type Quotas } from "../../../../packages/runtime/core/model.ts";
import { conditions, isStoredRule, type Rule } from "./trigger-rules.ts";
import { eventIndex } from "../../../events/index.ts";
import { nextTime } from "../../../time/index.ts";

// 已由内核判定发生、尚未登记为批次的工作。等待期间不重新选择实现或读取观测值。
type Due = { record: TriggerRecord; versions: Versions; value?: number };
type Run = TriggerKey & {
  lastId?: string; running?: TriggerRecord; waiting?: Due[]; error?: string;
  retired?: Rule;
};
type Change = { source: string; version: number; value: number };
export type TriggerHost = {
  wake(): void;
  versions(rule: Rule): Versions;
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

function validRun(run: unknown): run is Omit<Run, "retired"> & { retired?: true | Rule } {
  if (!object(run) || typeof run.rule !== "string" || typeof run.object !== "string"
    || (run.error !== undefined && typeof run.error !== "string")
    || (run.lastId !== undefined && typeof run.lastId !== "string")) return false;
  const matches = (record: unknown) => object(record) && record.rule === run.rule && record.object === run.object
    && natural(record.occurrence) && natural(record.at);
  if (run.running !== undefined && (!run.lastId || !matches(run.running))) return false;
  if (run.retired !== undefined && run.retired !== true && !isStoredRule(run.retired)) return false;
  return run.waiting === undefined || (Array.isArray(run.waiting) && run.waiting.every(work =>
    object(work) && matches(work.record) && object(work.versions) && isStringArray(Object.values(work.versions))
    && (work.value === undefined || typeof work.value === "number" && Number.isFinite(work.value))));
}

function restore(rules: Map<string, Rule>, saved: unknown, legacy: boolean) {
  const current = new Triggers([...rules.values()].flatMap(conditions)).snapshot();
  const disabled = new Set<string>();
  const runs = new Map<string, Run>();
  const changes: Change[] = [];
  if (saved === undefined) {
    // 旧版状态没有自动执行授权，须管理员显式启用。
    if (legacy) for (const rule of rules.keys()) disabled.add(rule);
    return { current, dormant: [], disabled, runs, changes };
  }
  if (!object(saved) || !isStringArray(saved.disabled) || !Array.isArray(saved.runs) || !Array.isArray(saved.changes)) {
    throw new Error("触发快照缺少规则状态");
  }
  const prior = Triggers.restore(saved.engine).snapshot();
  const entries = new Map(prior.entries.map(entry => [key(entry.rule), entry]));
  // 未配置的规则只归档，不进入驱动，也不改写管理员设置的暂停状态。
  const dormant = prior.entries.filter(entry => !rules.has(entry.rule.rule));
  current.entries = current.entries.map(entry => entries.get(key(entry.rule)) ?? entry);
  for (const rule of saved.disabled) disabled.add(rule);
  // 只有显式退订的待办可按原授权排空。暂缺配置的同名规则仍须等待恢复。
  const retired = new Map<string, Rule>();
  if (saved.retired !== undefined) {
    if (!Array.isArray(saved.retired)) throw new Error("退役规则表无效");
    for (const rule of saved.retired) {
      if (!isStoredRule(rule) || retired.has(rule.key)) throw new Error("退役规则无效或重复");
      retired.set(rule.key, rule);
    }
  }
  const grants = new Map<Rule, { objects: Set<string>; actions: Set<string> }>();
  function checkGrant(rule: Rule, run: Omit<Run, "retired">) {
    let grant = grants.get(rule);
    if (!grant) {
      grant = { objects: new Set(rule.objects), actions: new Set(rule.actions) };
      grants.set(rule, grant);
    }
    if (!grant.objects.has(run.object)
      || run.waiting?.some(work => Object.keys(work.versions).some(action => !grant.actions.has(action)))) {
      throw new Error("触发待办超出原规则授权范围");
    }
  }
  for (const run of saved.runs) {
    if (!validRun(run)) throw new Error("触发快照轮次不一致");
    const id = key(run);
    if (runs.has(id) || !entries.has(id)) throw new Error("触发快照轮次不一致");
    // 旧快照逐对象内联规则；合并前逐份确认身份和内容，不能以后一个覆盖前一个。
    if (run.retired && run.retired !== true) {
      const prior = retired.get(run.rule);
      if (run.retired.key !== run.rule || prior && !isDeepStrictEqual(prior, run.retired)) {
        throw new Error("退役规则与原轮次不一致");
      }
      if (!prior) retired.set(run.rule, run.retired);
    }
    const original = run.retired ? retired.get(run.rule) : undefined;
    if (run.retired && !original) throw new Error("触发快照缺少退役规则");
    if (original) checkGrant(original, run);
    const active = rules.get(run.rule);
    if (active && active !== original && run.waiting) checkGrant(active, run);
    for (const work of run.waiting ?? []) Object.freeze(work.versions);
    runs.set(id, { ...run, retired: active || !run.waiting?.length ? undefined : original });
  }
  for (const change of saved.changes) {
    if (!object(change) || typeof change.source !== "string" || !natural(change.version) || !natural(change.value)) {
      throw new Error("触发快照余量记录不完整");
    }
    changes.push({ source: change.source, version: change.version, value: change.value });
  }
  return { current, dormant, disabled, runs, changes };
}

// 计时和防抖共用一条有序时间线。即时事件与阈值只按对象访问，不参与 tick 和 next。
function partition(rules: Map<string, Rule>, { version, entries }: TriggerSnapshot) {
  function timed(id: string) {
    const { when } = rules.get(id)!;
    return when.kind === "time" || (when.kind === "event" && !!when.debounceMs);
  }
  const groups = Object.groupBy(entries, entry => timed(entry.rule.rule) ? "timers" : "events");
  const events = Triggers.restore({ version, entries: groups.events ?? [] });
  const timers = groups.timers && Triggers.restore({ version, entries: groups.timers });
  return {
    timers,
    forRule: (id: string) => timers && timed(id) ? timers : events,
    snapshot(): TriggerSnapshot {
      const state = events.snapshot();
      if (!timers) return state;
      if (!state.entries.length) return timers.snapshot();
      // 两组都沿用声明次序，按原规则的对象数合回一份快照。
      const due = timers.snapshot().entries.values();
      const instant = state.entries.values();
      const merged: TriggerSnapshot["entries"] = [];
      for (const { key, objects } of rules.values()) {
        const source = timed(key) ? due : instant;
        for (const _ of objects) merged.push(source.next().value!);
      }
      return { version, entries: merged };
    },
  };
}

export function createHostTriggers(
  rules: Map<string, Rule>, saved: unknown, legacy: boolean, host: TriggerHost, clock?: TriggerClock,
) {
  if (!rules.size && saved === undefined) return;
  const { current, dormant, disabled, runs, changes } = restore(rules, saved, legacy);
  for (const entry of current.entries) if (disabled.has(entry.rule.rule)) entry.paused = true;
  const engine = partition(rules, current);
  // 只有在途的巡检需要核对结算。已完成事件保留查询记录，不参与每次上报的扫描。
  const running = new Set([...runs.values()].filter(run => run.running));
  const driver = new TriggerDriver(host.wake, clock);
  const monitored = new Map<string, number | undefined>();
  const bySource = eventIndex<TriggerKey>();
  // 暂停中的待办即使退役也不能绕过暂停，在原规则恢复并获准后再接续。
  const paused = new Set([...current.entries, ...dormant].filter(entry => entry.paused).map(entry => key(entry.rule)));
  function subscriptions() {
    const prior = new Map(monitored);
    monitored.clear();
    bySource.clear();
    for (const { key: rule, when, objects } of rules.values()) {
      if (disabled.has(rule) || when.kind === "time") continue;
      const kind = when.kind === "event" ? "event" : when.shared ? "available" : "observe";
      if (kind === "available") monitored.set(when.source, prior.get(when.source));
      for (const object of objects) bySource.add(kind, when.source, object, { rule, object });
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

  const sources = bySource.match;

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
    const stop = disabled.has(rule.key) || action === "pause-trigger";
    const group = engine.forRule(rule.key);
    for (const object of rule.objects) {
      group.setPaused(rule.key, stop, object);
      const id = key({ rule: rule.key, object });
      if (stop) paused.add(id);
      else paused.delete(id);
    }
    return true;
  }

  function reconcile(run: Run) {
    if (!run.running || !run.lastId) return;
    const finished = host.settled(run.lastId);
    if (!finished) return;
    const { rule, object: target, at, occurrence } = run.running;
    delete run.running;
    running.delete(run);
    const when = rules.get(rule)?.when;
    if (when?.kind !== "time" || !when.policy) return;
    const next = object(finished.result) ? finished.result.nextAt : undefined;
    let planned: number | null = null;
    try {
      planned = nextTime(at, next);
    } catch (error) {
      run.error = error instanceof Error ? error.message : "下一次巡检时间无效";
    }
    delete run.waiting;
    engine.forRule(rule).plan({ rule, object: target, version: occurrence, at: planned });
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
    for (const run of recheck ? runs.values() : running) {
      if (run.running) {
        reconcile(run);
        if (!run.running) readyRuns.add(run);
      }
      if (recheck && run.waiting) readyRuns.add(run);
    }
    for (const { source, value, version } of changes) {
      for (const target of sources("available", source)) {
        for (const record of engine.forRule(target.rule).observe({ ...target, at: now, value, version })) collect(record, value);
      }
    }
    changes.length = 0;
    for (const observation of input) {
      for (const record of engine.forRule(observation.rule).observe(observation)) collect(record, observation.value);
    }
    if (engine.timers) for (const record of engine.timers.tick(now)) collect(record);
    // 缺件不创建重试定时器。只在恢复、绑定/启用变化或本对象产生新工作时复核。
    if (!readyRuns.size) return staged;
    for (const run of readyRuns) {
      const rule = rules.get(run.rule) ?? run.retired;
      if (!run.waiting || run.running || !rule || paused.has(key(run))) continue;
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
        if (rule.when.kind === "time") {
          run.running = work.record;
          running.add(run);
        }
        delete run.error;
        staged.push(result.id);
      }
      run.waiting.splice(0, consumed);
      if (!run.waiting.length) {
        delete run.waiting;
        delete run.retired;
      }
    }
    return staged;
  }

  return {
    sources, control, advance,
    *pendingBindings() {
      for (const run of runs.values()) {
        for (const due of run.waiting ?? []) yield* Object.entries(due.versions);
      }
    },
    get onAvailable() { return monitored.size ? capture : undefined; },
    arm() { if (engine.timers) driver.arm(engine.timers.next()); },
    close() {
      closed = true;
      driver.close();
    },
    snapshot(replacement?: Map<string, Rule>) {
      const state = engine.snapshot();
      // 解绑时尚未到期的防抖窗口不算待办；重订保留序号和轮次，但不复活旧事件。
      if (replacement) for (const entry of state.entries) {
        if (replacement.has(entry.rule.rule)) continue;
        if (entry.rule.kind === "event") entry.next = null;
        if (entry.rule.kind === "threshold") entry.armed = true;
      }
      state.entries.push(...dormant);
      // 轮次已经登记后即按原请求和绑定排空。退役规则没有驱动，不产生下一轮。
      const retired = new Map<string, Rule>();
      const saved = [...runs.values()].map(run => {
        if (!run.waiting?.length) return run;
        const rule = run.retired ?? (replacement && !replacement.has(run.rule) ? rules.get(run.rule) : undefined);
        if (!rule) return run;
        retired.set(run.rule, rule);
        return { ...run, retired: true };
      });
      return { engine: state, disabled: [...disabled], runs: saved, changes,
        retired: retired.size ? [...retired.values()] : undefined };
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
