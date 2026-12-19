import { hash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { advanceSequence } from "../plugins/events/index.ts";
import { openAttachments } from "./attachments.ts";
import { TriggerDriver, type TriggerClock, type TriggerObservation, type TriggerRecord } from "../vendor/scheduler-core/src/triggers.ts";
import { asJson, digest, nested, preflight, slotsOf } from "./bindings.ts";
import { isCatalogState, openCatalog, type CatalogState, type Versions } from "./catalog.ts";
import { readDocument } from "./config.ts";
import { readFaultState, type FaultState } from "./faults.ts";
import { createHostTriggers, type TriggerHost } from "./host-triggers.ts";
import { object, type Binding, type Json, type Quotas, type Registry, type Schedule, type Task } from "./model.ts";
import { expandRequest, readQuotas } from "./request.ts";
import { compileResourceDemand } from "./resource-policy.ts";
import { createRuntime, UnconfirmedCall, type Call } from "./runtime.ts";
import { createScheduler } from "./scheduler.ts";
import { openStore, prepareSnapshot } from "./store.ts";
import { readRules, requestFor, triggerRule, type Rule } from "./trigger-rules.ts";

type Operation = "pause" | "resume" | "stop" | "rerun" | "cleanup";
type Outcome = { status: "done"; result: Json } | { status: "failed" | "cancelled" | "unconfirmed"; error: string };
type Status = "queued" | "running" | "paused" | Outcome["status"];
type Item = { task: Task; paused?: boolean; stopping?: boolean; outcome?: Outcome };
type Batch = {
  id: string; digest: string; versions: Versions; schedule: Schedule; items: Item[];
  paused?: boolean; rerun?: boolean;
  trigger?: { name: string; object: string; round: number; at: number };
};
type Saved = {
  limits: Quotas; catalog: CatalogState; batches: Batch[]; calls: Json;
  scheduler: unknown; faults: unknown; triggers?: unknown; subscriptions?: Json[];
  sequences?: Record<string, number>;
};
type Catalog = Awaited<ReturnType<typeof openCatalog>>;
type Contracts = ReadonlyMap<string, Omit<Binding, "plugin">>;
type Event = { kind: string; revision: number };

type Hold = "request" | "transfer" | "control" | "checkpoint" | "borrow" | "memory";
type Blocker = "startup" | "checkpoint-failed" | "release-failed" | "external-lease"
  | "work" | "queued" | "running" | "paused" | "unconfirmed" | "usage" | "subscription" | "watch" | "listener";

const monotonic: TriggerClock = {
  now: () => Math.floor(performance.now()),
  schedule(at, wake) {
    const timer = setTimeout(wake, at - this.now());
    return () => clearTimeout(timer);
  },
};

// 同一事件循环内完成最后复核和关闭受理。TriggerDriver 还会核对已撤销但出队的旧通知。
export function idleGuard(timeoutMs: number, expire: () => void, clock = monotonic) {
  const counts = new Map<Blocker | Hold, number>([["startup", 1]]);
  let since: number | undefined;
  let stopped = false;
  const driver = new TriggerDriver(() => {
    if (stopped || counts.size) return;
    stopped = true;
    expire();
  }, clock);
  function set(reason: Blocker | Hold, count: number) {
    if (count) counts.set(reason, count);
    else counts.delete(reason);
    if (stopped) return;
    if (counts.size && since !== undefined) {
      since = undefined;
      driver.arm(null);
    } else if (!counts.size && since === undefined) {
      since = clock.now();
      driver.arm(since + timeoutMs);
    }
  }
  return {
    block(reason: Blocker, active: boolean) { set(reason, active ? 1 : 0); },
    hold(reason: Hold) {
      if (stopped) fail(503, "宿主正在关闭，请重新连接");
      set(reason, (counts.get(reason) ?? 0) + 1);
      let released = false;
      return () => {
        if (!released) set(reason, counts.get(reason)! - 1);
        released = true;
      };
    },
    inspect() {
      return { timeoutMs, idleMs: since === undefined ? 0 : clock.now() - since, blockers: [...counts.keys()] };
    },
    close() { stopped = true; driver.close(); },
  };
}
type Idle = ReturnType<typeof idleGuard>;

function unsettled({ outcome }: Item) {
  return !outcome || outcome.status === "unconfirmed";
}

// 只索引已确认的公开报告与执行状态。progress 是插件的私有接续信息。
function callsByPosition(snapshot: readonly Call[], idle?: Idle) {
  const calls = new Map<string, Call["state"] & { report?: Json }>();
  let queued = false, running = false, unconfirmed = false;
  for (const { state, positions, report } of snapshot) {
    queued ||= state.status === "queued";
    running ||= state.status === "running";
    unconfirmed ||= state.status === "unconfirmed";
    const fact = { ...state, report };
    for (const at of Object.keys(positions)) calls.set(at, fact);
  }
  idle?.block("queued", queued);
  idle?.block("running", running);
  idle?.block("unconfirmed", unconfirmed);
  return calls;
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

function nameOf(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || value.trim() !== value) fail(400, field + " 需要非空名称");
  return value;
}

function sequenceTable(value: unknown): value is Record<string, number> {
  return object(value) && Object.values(value).every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
}

// 编号只在本次快照内有效。0 引用同一份快照的 catalog.active；其余修订随最后一个引用一起退出。
function saveBatches(active: Versions, batches: Iterable<Batch>) {
  const index = new Map<Versions, number>([[active, 0]]);
  const revisions: Versions[] = [];
  const rows = Array.from(batches, batch => {
    let id = index.get(batch.versions);
    if (id === undefined) {
      id = revisions.push(batch.versions);
      index.set(batch.versions, id);
    }
    return { ...batch, versions: id };
  });
  return { batches: rows, revisions };
}

function snapshot(value: unknown): (Saved & { checksum: string }) | undefined {
  if (value === undefined) return;
  if (!object(value) || value.format !== 1 || !object(value.data)
    || value.checksum !== hash("sha256", JSON.stringify(value.data))) throw new Error("状态文件格式或摘要错误");
  const { limits, catalog, batches, revisions, scheduler, calls, faults, triggers, subscriptions, sequences } = value.data;
  if (sequences !== undefined && !sequenceTable(sequences)) throw new Error("来源序号无效");
  if (subscriptions !== undefined && !Array.isArray(subscriptions)) throw new Error("订阅记录需要数组");
  if (faults === undefined) throw new Error("状态文件缺少故障快照");
  if (!Array.isArray(batches) || !object(scheduler) || !Array.isArray(calls)) throw new Error("状态文件缺少托管记录");
  // 增量连续并不保证跨表一致。少了原调用时重新运行，会再次外发且无法归还旧票。
  const callIds = new Set<string>();
  for (const call of calls) {
    if (object(call) && typeof call.callId === "string") callIds.add(call.callId);
  }
  if (!Array.isArray(scheduler.entries)) throw new Error("状态文件缺少调度票据");
  for (const row of scheduler.entries) {
    if (!object(row) || typeof row.key !== "string") throw new Error("调度票据格式错误");
    // 宿主只核对跨表归属。外部票的结构、策略和内核占用由调度器一起校验。
    if (row.external === undefined) {
      if (!callIds.has(row.key)) throw new Error("调度票据缺少对应的原调用");
    } else if (callIds.has(row.key)) throw new Error("外部额度票据与原调用冲突");
  }
  // 旧版逐批内联绑定；新旧表均须引用已登记的 pin，原件是否可用另行核对。
  const archived = revisions === undefined ? batches.map(batch => object(batch) && batch.versions) : revisions;
  if (!Array.isArray(archived) || !isCatalogState(catalog, archived)) throw new Error("托管目录或批次绑定修订无效");
  for (const table of archived) Object.freeze(table);
  const tables = [catalog.active, ...archived];
  const inline = revisions === undefined ? new Map<string, unknown>([[JSON.stringify(catalog.active), catalog.active]]) : undefined;
  const ids = new Set<string>();
  for (const batch of batches) {
    if (!object(batch) || typeof batch.id !== "string" || ids.has(batch.id) || typeof batch.digest !== "string"
      || !object(batch.schedule) || !Array.isArray(batch.items) || !batch.items.length
      || !batch.items.every(i => object(i) && object(i.task) && typeof i.task.id === "string")) {
      throw new Error("批次记录不完整或提交号重复");
    }
    if (!inline) {
      const id = batch.versions;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0 || id >= tables.length) {
        throw new Error("批次引用的绑定修订不存在");
      }
      batch.versions = tables[id];
    } else if (!batch.trigger && !batch.rerun) {
      // 只在迁移普通提交时合并相同的完整表；不能从同名触发器推断授权修订。
      const key = JSON.stringify(batch.versions);
      if (!inline.has(key)) inline.set(key, batch.versions);
      batch.versions = inline.get(key);
    }
    ids.add(batch.id);
  }
  return { checksum: value.checksum, limits: readQuotas(limits, "状态 limits", "limits"), catalog, batches,
    scheduler, calls, faults, triggers, subscriptions, sequences };
}

function missing(task: Task, registry: Contracts, versions: Versions, catalog: Catalog) {
  function find(action: string, input: Json): string | undefined {
    const binding = registry.get(action);
    if (!binding) {
      if (!Object.hasOwn(versions, action)) return "$" + action + "：未绑定实例";
      return "$" + action + "@" + catalog.publicVersion(action, versions[action]) + "：受信模块缺失、不可加载或摘要不符";
    }
    for (const call of nested(binding, input).values()) {
      const error = find(call.action, call.input);
      if (error) return error;
    }
  }
  return find(task.action, task.input);
}

export async function readHostConfig(configPath: string) {
  const config = await readDocument(configPath);
  if (!object(config)) throw new Error("需要托管配置");
  const base = dirname(resolve(configPath));
  const state = resolve(base, nameOf(config.state, "state"));
  const log = config.log === undefined ? undefined : resolve(base, nameOf(config.log, "log"));
  const paths = [state, resolve(configPath), ...(log ? [log] : [])];
  if (new Set(paths.map(file => file.toLowerCase())).size !== paths.length) throw new Error("配置、状态和日志须分别保存");
  return { configPath, config, state, log };
}

export async function openHost(source: string | Awaited<ReturnType<typeof readHostConfig>>, clock?: TriggerClock, idle?: Idle) {
  const { configPath, config, state, log } = typeof source === "string" ? await readHostConfig(source) : source;
  // 只让宿主持有读写生命周期所需的方法，避免清理批次后仍保留启动时的整份快照。
  const { saved: initial, ...store } = await openStore(state);
  try {
    const saved = snapshot(initial);
    if (config.init !== undefined && !object(config.init)) throw new Error("init 需要对象");
    const { consecutive, ...init } = object(config.init) ? config.init : {};
    const faultState = readFaultState(consecutive, saved?.faults);
    const catalog = await openCatalog(configPath, init, config.catalog, saved);
    try {
      const rules = await readRules(configPath, config.triggers, catalog.limits);
      const attachments = await openAttachments(resolve(configPath), state, catalog, saved?.catalog.attachments);
      return await start(store, catalog, faultState, attachments, rules, saved, log, clock, idle);
    } catch (error) {
      await catalog.close();
      throw error;
    }
  } catch (error) {
    await store.close({ checkpoint: false });
    throw error;
  }
}

async function start(
  store: Pick<Awaited<ReturnType<typeof openStore>>, "saveSnapshot" | "close">, catalog: Catalog,
  faultState: FaultState, attachments: Awaited<ReturnType<typeof openAttachments>>,
  baseRules: Map<string, Rule>, saved?: ReturnType<typeof snapshot>, log?: string, clock?: TriggerClock, idle?: Idle,
) {
  const limits = catalog.limits;
  const recovering = saved !== undefined;
  const batches = new Map(saved?.batches.map(batch => [batch.id, batch]));
  const subscriptions = new Map<string, { key: string; spec: Json }>();
  // 序号属于上报来源而非某个订阅。取消、重订或增加第二个监听者都不会重置水位。
  const sequences = new Map(Object.entries(saved?.sequences ?? {}));
  let rules = new Map(baseRules);
  const restoredRules = [...attachments.active.values()].flatMap(grant => grant.rules);
  for (const spec of saved?.subscriptions ?? []) {
    const rule = subscription(spec);
    restoredRules.push(rule);
    subscriptions.set(rule.name, { key: rule.key, spec });
  }
  addRules(rules, restoredRules);
  const triggerHost: TriggerHost = {
    wake() {
      if (closing || failed) return;
      void serial(() => publish("trigger")).catch(() => { /* 保存失败已锁死宿主 */ });
    },
    versions: triggerVersions,
    stage(rule, { record, value, versions }) {
      const bindings = catalog.bindings(versions);
      const rejection = () => bindings.size === Object.keys(versions).length ? "invalid" : "missing";
      let batch;
      try {
        batch = triggerBatch(rule, record, versions, bindings, value);
      } catch {
        return rejection();
      }
      if (batches.has(batch.id)) throw new Error("触发身份与已有批次冲突");
      if (stage(batch, bindings) !== undefined) return rejection();
      return { id: batch.id };
    },
    settled(id) {
      const batch = batches.get(id);
      if (!batch) throw new Error("触发快照缺少未结算的批次");
      if (batch.items.some(unsettled)) return;
      const first = batch.items[0].outcome;
      return first?.status === "done" ? { result: first.result } : {};
    },
  };
  let triggers = createHostTriggers(rules, saved?.triggers, recovering, triggerHost, clock);
  // 先校验规则和待办，再让目录加载接续需要的旧实现。恢复与释放使用同一组引用。
  function* pendingBindings(calls: readonly Call[]): Generator<[string, string]> {
    // 首项可以已取消，甚至外层已结束，但它的嵌套调用仍可能在为另一批工作。
    const held = new Set<string>();
    const groups = new Map<string, string[]>();
    for (const call of calls) {
      if (call.childBatchOf !== undefined && call.origin) groups.set(call.callId, call.origin.path);
    }
    for (const { key, origin, state } of calls) {
      if (key && origin && ["queued", "running", "unconfirmed"].includes(state.status)) {
        const path = groups.get(origin.path[0]) ?? origin.path;
        held.add(JSON.stringify(path.slice(0, 2)));
      }
    }
    const expanded = new Set<Versions>();
    for (const { id, versions, items } of batches.values()) {
      for (const item of items) {
        if (expanded.has(versions)) break;
        if (!unsettled(item) && (!held.size || !held.has(JSON.stringify([id, item.task.id])))) continue;
        const { action, input } = item.task;
        yield [action, versions[action]];
        const root = catalog.lookup(action, versions[action]);
        if (!root) continue;
        for (const child of nested(root, input).values()) {
          yield [child.action, versions[child.action]];
          const binding = catalog.lookup(child.action, versions[child.action]);
          // 子动作的实参可被回调替换，可能需要冻结表中的其他槽位目标。
          if (binding && slotsOf(binding).length) {
            yield* Object.entries(versions);
            expanded.add(versions);
            break;
          }
        }
      }
    }
    yield* triggers?.pendingBindings() ?? [];
  }
  const scheduler = createScheduler(limits, saved?.scheduler,
    (...args) => triggers?.onAvailable?.(...args), () => !!triggers?.onAvailable);
  // 恢复插件绑定可能让出事件循环；在排队票重新派发前记住原快照的版本。
  let savedRevision = scheduler.revision;
  function originFor(id: string, childOf?: string) {
    const batch = batches.get(childOf ?? id);
    // 独立组合子批没有宿主批次行，只能使用调度器已核验且尚未清理的原策略。
    const schedule = childOf === undefined ? batch?.schedule : scheduler.registeredPolicy(id);
    if (!batch || !schedule || (childOf !== undefined && batches.has(id))) {
      throw new UnconfirmedCall("共享调用缺少原始批次或策略");
    }
    return { bindings: catalog.bindings(batch.versions), schedule };
  }
  // 每次派发都显式提供对应修订，运行时不常驻持有启动时的实现。
  const runtime = createRuntime(new Map(), saved?.calls, scheduler, checkpoint, faultState, originFor);
  const { faults } = runtime;
  const initial = runtime.snapshot();
  if (initial.some(call => call.childBatchOf !== undefined && batches.has(call.callId))) {
    throw new Error("托管快照中提交号与内部组合子批冲突");
  }
  let confirmed = callsByPosition(initial, idle);
  for (const batch of batches.values()) {
    for (const { task, outcome } of batch.items) {
      if (outcome?.status !== "done") continue;
      const fact = confirmed.get(JSON.stringify([batch.id, task.id]));
      if (fact?.status !== "done" || !isDeepStrictEqual(fact.result, outcome.result)) {
        throw new Error("完成回执与原调用结果不一致");
      }
    }
  }
  if (saved?.catalog.versions.some(pin => pin.grant)) await attachments.restore(catalog.attached(pendingBindings(initial)));
  const active = new Map<Item, AbortController>();
  const unavailable = new Map<Item, string>();
  const listeners = new Set<(event: Event) => void>();
  let revision = 0;
  let failed: Error | undefined;
  let closing: Promise<void> | undefined;
  let tail = Promise.resolve();
  let persisted = saved?.checksum ?? "";
  let writing = Promise.resolve();
  let pendingCalls: Promise<void> | undefined;
  let capturedProgress = runtime.progressRevision;
  let timer: NodeJS.Timeout | undefined;
  let unresolved = false;
  let retiring = false;

  // 随活动项启停进度保存。仅有历史记录时不保留轮询定时器。
  function workChanged() {
    idle?.block("work", !!active.size || !!unavailable.size || unresolved);
    if (!active.size || closing || failed) {
      clearInterval(timer);
      timer = undefined;
    } else {
      timer ??= setInterval(() => {
        if (!failed && capturedProgress !== runtime.progressRevision) void checkpoint("progress").catch(() => {});
      }, 500).unref();
    }
  }

  function bindingsChanged() {
    if (!idle) return;
    let watching = false;
    for (const grant of attachments.active.values()) if (grant.watch.length) { watching = true; break; }
    idle.block("watch", watching);
    idle.block("external-lease", scheduler.hasExternalWork);
    idle.block("usage", scheduler.hasUsage);
  }

  // 控制请求与结果发布串行，运行和插件保存不占用控制队列。
  function serial<T>(fn: () => T | Promise<T>) {
    if (closing || retiring) return Promise.reject(Object.assign(new Error("宿主正在关闭"), { statusCode: 503 }));
    const release = idle?.hold("control");
    const result = tail.then(() => {
      if (failed) throw failed;
      if (closing) fail(503, "宿主正在关闭");
      return fn();
    });
    tail = result.then(() => release?.(), () => release?.());
    return result;
  }

  function notify(kind: string) {
    const event = { kind, revision: ++revision };
    for (const listener of listeners) void Promise.resolve().then(() => listener({ ...event })).catch(() => {});
    const line = JSON.stringify({ ...event, at: new Date() });
    if (log) void appendFile(log, line + "\n", { mode: 0o600 }).catch(() => {});
    else {
      try { console.error(line); } catch { /* 控制台不可用不影响执行 */ }
    }
  }

  function checkpoint(kind: string) {
    // 同轮并发调用共用一次快照，均等到落盘后才能继续。取快照前先分开下一组。
    if (kind === "call" && pendingCalls) return pendingCalls;
    const release = !closing && !retiring && idle ? idle.hold("checkpoint") : undefined;
    if (kind !== "call") return persist(kind).finally(release);
    return pendingCalls = Promise.resolve().then(() => {
      pendingCalls = undefined;
      return persist(kind);
    }).finally(release);
  }

  async function persist(kind: string) {
    if (failed) throw failed;
    try {
      const state = catalog.snapshot();
      const data = {
        limits, catalog: { ...state, attachments: attachments.snapshot() }, ...saveBatches(state.active, batches.values()),
        subscriptions: subscriptions.size ? Array.from(subscriptions.values(), item => item.spec) : undefined,
        sequences: sequences.size ? Object.fromEntries(sequences) : undefined,
        scheduler: scheduler.snapshot(), calls: runtime.snapshot(), faults: faults.snapshot(), triggers: triggers?.snapshot(),
      } satisfies Omit<Saved, "batches"> & ReturnType<typeof saveBatches>;
      capturedProgress = runtime.progressRevision;
      if (idle && !retiring) {
        const state = data.triggers;
        const disabled = new Set(state?.disabled);
        let listening = false;
        for (const key of rules.keys()) if (!disabled.has(key)) { listening = true; break; }
        idle.block("subscription", listening || !!state?.runs.some(run => run.waiting?.length) || !!state?.changes.length);
        idle.block("paused", active.size > 0 && (data.scheduler.blocks.length > 0 || data.scheduler.pausedLimits.length > 0));
        bindingsChanged();
      }
      const snapshot = prepareSnapshot(data);
      const { checksum } = snapshot;
      if (checksum === persisted && kind !== "idle") return await writing;
      persisted = checksum;
      // 暂停是在线核对完整快照的边界；其余变更只等本次增量提交。
      writing = store.saveSnapshot(snapshot, { checkpoint: kind === "pause" || kind === "close" || kind === "idle" }).then(async () => {
        savedRevision = data.scheduler.state.revision;
        confirmed = callsByPosition(data.calls, idle);
        notify(kind);
        if (persisted === checksum) await catalog.releaseUnused(data.catalog.active, pendingBindings(data.calls));
      });
      await writing;
    } catch (cause) {
      halt("托管快照写入失败，执行已中止", cause);
    }
  }

  function halt(message: string, cause: unknown): never {
    if (failed) throw failed;
    clearInterval(timer);
    idle?.block("checkpoint-failed", true);
    failed = Object.assign(new Error(message, { cause }), { statusCode: 503 });
    triggers?.close();
    for (const controller of active.values()) controller.abort("shutdown");
    throw failed;
  }

  async function publish(kind: string, input?: TriggerObservation[]) {
    if (!triggers) return checkpoint(kind);
    try {
      const recheck = ["recover", "register", "attach", "resume-trigger", "enable-trigger"].includes(kind);
      const staged = triggers.advance(input, recheck);
      await checkpoint(kind);
      if (closing || failed) return;
      triggers.arm();
      for (const id of staged) {
        const batch = get(id);
        if (log && batch.trigger) {
          const { name, object, round } = batch.trigger;
          const line = JSON.stringify({ at: new Date(), kind: "trigger-submit", name, object, round, id });
          void appendFile(log, line + "\n", { mode: 0o600 }).catch(() => {});
        }
        dispatch(batch);
      }
    } catch (cause) {
      halt("触发状态更新失败，执行已中止", cause);
    }
  }

  function get(id: string) {
    return batches.get(id) ?? fail(404, "提交号不存在");
  }

  function callsByItem(rows: ReturnType<typeof scheduler.inspect>) {
    return Map.groupBy(rows, row => JSON.stringify([row.batchId, row.id]));
  }

  function view(batch: Batch, index = callsByItem(scheduler.inspect(new Set([batch.id])))) {
    const { id } = batch;
    const items = batch.items.map(item => {
      const { task, paused } = item;
      const error = unavailable.get(item);
      const outcome = error ? { status: "unconfirmed" as const, error } : item.outcome;
      const position = JSON.stringify([id, task.id]);
      const calls = index.get(position) ?? [];
      const fact = confirmed.get(position);
      const running = fact?.status === "running" || calls.some(call => call.status === "running");
      const status: Status = outcome?.status ?? (batch.paused || paused ? "paused" : running ? "running" : "queued");
      return { id: task.id, action: task.action, version: catalog.publicVersion(task.action, batch.versions[task.action]), status,
        ...structuredClone(outcome), reasons: calls.flatMap(c => c.reasons),
        ...(fact?.report !== undefined ? { progress: structuredClone(fact.report) } : {}) };
    });
    const order: Status[] = ["running", "queued", "paused", "unconfirmed", "failed", "cancelled", "done"];
    return { id, status: order.find(s => items.some(i => i.status === s))!, items,
      ...(batch.trigger && { trigger: { ...batch.trigger } }) };
  }

  function dispatch(batch: Batch, bindings?: Registry) {
    const policy = scheduler.policyFor(batch.id, batch.schedule);
    for (const item of batch.items) {
      if (active.has(item)) continue;
      const fact = confirmed.get(JSON.stringify([batch.id, item.task.id]));
      // 调用可能已结算，但进程在宿主写回执前退出。恢复时直接采纳已确认事实。
      if (item.outcome && !(item.outcome.status === "unconfirmed" && (fact?.status === "running" || fact?.status === "queued"))) {
        unresolved ||= item.outcome.status === "unconfirmed";
        continue;
      }
      if (fact?.status === "done") {
        item.outcome = { status: "done", result: fact.result };
        continue;
      }
      if (fact?.status === "cancelled") {
        item.outcome = { status: "cancelled", error: "已停止" };
        continue;
      }
      if (item.stopping) {
        unresolved = true;
        item.outcome = { status: "unconfirmed", error: "停止中断，须核对原调用" };
        continue;
      }
      delete item.outcome;
      bindings ??= catalog.bindings(batch.versions);
      const error = missing(item.task, bindings, batch.versions, catalog);
      if (error) {
        unavailable.set(item, error);
        continue;
      }
      const controller = new AbortController();
      active.set(item, controller);
      // 显式重跑须创建根调用；其余动作仍可复用原有的按需取值。
      const { action } = item.task;
      const root = bindings.get(action)!;
      const target = batch.rerun && root.plugin.key ? { ...root, plugin: { ...root.plugin, key: undefined } } : root;
      // 无槽动作不会从实参引入其他动作。含槽时须保留原作用域，不能只取请求里静态可见的名字。
      const registry = !slotsOf(root).length ? new Map([[action, target]])
        : target === root ? bindings : new Map(bindings).set(action, target);
      const work = runtime.run([item.task], batch.id, controller.signal, policy, registry);
      void work.then<Outcome, Outcome>(
        ([{ result }]) => ({ status: "done", result }),
        cause => {
          const status = runtime.status(batch.id, item.task.id);
          if (status === "queued" && cause instanceof UnconfirmedCall) {
            return { status: "unconfirmed", error: "等待原单绑定恢复，未派发" };
          }
          if (status === "unconfirmed" || (status === "running" && !item.stopping)) {
            return { status: "unconfirmed", error: "调用结果未确认，请按原身份核对" };
          }
          if (item.stopping) return { status: "cancelled", error: "已停止" };
          return { status: "failed", error: "$" + item.task.action + " 调用失败" };
        },
      ).then(outcome => serial(async () => {
        active.delete(item);
        item.outcome = outcome;
        unresolved ||= outcome.status === "unconfirmed";
        workChanged();
        delete item.stopping;
        await publish("settle");
      })).catch(() => { /* 关闭时按调用快照接续；保存失败已锁死宿主 */ });
    }
    workChanged();
  }

  // 预检失败不登记。手动提交返回具体原因，自动触发按原绑定是否可用决定是否保留待办。
  function stage(batch: Batch, registry: Registry): string | undefined {
    const tasks = batch.items.map(item => item.task);
    try {
      preflight(tasks, registry);
      scheduler.check(tasks, registry, batch.id, batch.schedule);
    } catch (error) {
      return error instanceof Error ? error.message : "整批预检失败";
    }
    batches.set(batch.id, batch);
  }

  async function accept(batch: Batch, bindings: Registry) {
    const error = stage(batch, bindings);
    if (error !== undefined) fail(400, error);
    await checkpoint("submit");
    dispatch(batch, bindings);
    return view(batch);
  }

  function expand(request: Json, bindings: Contracts) {
    const { tasks, schedule = {} } = expandRequest(request, bindings);
    return { items: tasks.map(task => ({ task })), schedule };
  }

  function triggerVersions(rule: Rule) {
    return catalog.freeze(rule.actions);
  }

  function checkAlertQuota({ when }: Rule, bindings: Contracts, schedule?: Schedule) {
    if (when.kind !== "threshold" || !when.shared) return;
    // 注册时也检查组合里间接消耗的池，不能等告警触发后才发现它在等待自己。
    const demand = schedule?.resources || schedule?.map ? compileResourceDemand(limits, schedule) : undefined;
    for (const [name, { uses }] of bindings) {
      if (uses && Object.hasOwn(demand ? demand(uses) : uses, when.source)) {
        throw new Error("$" + name + " 不能占用被监测额度");
      }
    }
  }

  function triggerBatch(rule: Rule, record: TriggerRecord, versions: Versions, bindings: Contracts, value?: number) {
    const { object, occurrence: round, at } = record;
    const id = "trigger-" + digest([versions, rule.key, object, round]);
    const request = requestFor(rule.request, record, value);
    const { items, schedule } = expand(request, bindings);
    if (rule.when.kind === "time" && rule.when.policy && items.length !== 1) {
      throw new Error("策略规则需要单项请求");
    }
    if (rule.when.kind === "threshold" && rule.when.shared) {
      checkAlertQuota(rule, bindings, schedule);
      // 运行时动态申请和内部组合也不能反过来消耗正在监测的余量。
      schedule.limits = { ...schedule.limits, [rule.when.source]: 0 };
    }
    return { id, digest: digest(request), versions, items, schedule, trigger: { name: rule.name, object, round, at } };
  }

  async function submit(id: string, input: Json) {
    nameOf(id, "id");
    const request = asJson(input, "请求");
    const fingerprint = digest(request);
    const prior = batches.get(id);
    if (prior) {
      if (prior.digest !== fingerprint) fail(409, "提交号已用于其他内容");
      return view(prior);
    }
    if (/^trigger-[0-9a-f]{64}$/.test(id)) fail(409, "提交号为宿主触发规则保留");
    // 已登记却没有独立宿主回执的是组合子批。复用它的位置会把旧子项当作本次结果。
    if (scheduler.registeredPolicy(id)) fail(409, "提交号已被内部组合子批使用");
    const versions = catalog.freeze();
    const bindings = catalog.bindings(versions);
    let expanded;
    try {
      expanded = expand(request, bindings);
    } catch (error) {
      fail(400, error instanceof Error ? error.message : "请求展开失败");
    }
    return accept({ id, digest: fingerprint, versions, ...expanded }, bindings);
  }

  async function cleanup(batch: Batch) {
    const { id } = batch;
    const rows = scheduler.inspect(new Set([id]));
    if (batch.items.some(unsettled) || rows.some(row => ["pending", "paused", "running"].includes(row.status))) {
      fail(409, "只能清理已结算的整批任务");
    }
    const prior = view(batch, callsByItem(rows));
    try {
      runtime.cleanup(id);
      scheduler.disposeBatch(id);
    } catch {
      fail(409, "仍有调用或其他批次引用，无法清理");
    }
    batches.delete(id);
    await checkpoint("cleanup");
    return { ...prior, removed: true };
  }

  async function control(id: string, op: Operation, target?: string) {
    const batch = get(id);
    const items = batch.items.filter(i => target === undefined || i.task.id === target);
    if (!items.length) fail(404, "任务项不存在");
    if (op === "cleanup") {
      if (target !== undefined) fail(400, "清理须指定整批");
      return cleanup(batch);
    }
    if (op === "rerun") {
      if (items.some(unsettled)) fail(409, "仅可重跑已结算项");
      const versions = catalog.rerunVersions(batch.versions);
      const bindings = catalog.bindings(versions);
      if (items.some(({ task }) => missing(task, bindings, versions, catalog))) {
        fail(409, "原动作已退出授权或不可用，请按当前绑定重新提交");
      }
      const next = randomUUID();
      return accept({
        id: next, rerun: true, digest: digest([id, next]), versions,
        schedule: batch.schedule, items: items.map(({ task }) => ({ task })),
      }, bindings);
    }
    if (op !== "pause" && op !== "resume" && op !== "stop") fail(400, "不支持的控制动作");
    const selected = items.filter(i => !i.outcome && !i.stopping);
    const scope = target === undefined ? batch : items[0];
    // 原项退出后仍可解除其暂停范围，不能把仍被引用的嵌套调用锁死。
    if (!selected.length && !(op === "resume" && scope.paused)) return view(batch);
    if (op === "stop") {
      for (const item of selected) item.stopping = true;
    } else if (op === "pause") {
      scope.paused = true;
      scheduler.block(id, target);
    } else {
      delete scope.paused;
      scheduler.unblock(id, target);
    }
    await checkpoint(op);
    if (op === "stop") for (const item of selected) active.get(item)?.abort();
    return view(batch);
  }

  function inspect() {
    return {
      limits: { ...limits }, pausedLimits: scheduler.pausedLimits(), usage: scheduler.usage(), items: scheduler.inspect(),
      plugins: catalog.inspect(), faults: faults.inspect(), triggers: triggers?.inspect() ?? [],
      attachments: attachments.inspect(), subscriptions: [...subscriptions.keys()],
    };
  }

  function addRules(target: Map<string, Rule>, additions: Rule[]) {
    const names = new Set([...target.values()].map(rule => rule.name));
    for (const rule of additions) {
      if (names.has(rule.name)) throw new Error("触发规则名称冲突：" + rule.name);
      target.set(rule.key, rule);
      names.add(rule.name);
    }
  }

  function subscription(input: Json) {
    if (!object(input)) throw new Error("订阅需要对象");
    const { name, actions, ...rule } = input;
    return triggerRule(nameOf(name, "name"), rule, actions, limits, "subscription");
  }

  // 只在注册边界替换驱动。先检查整组规则和目标，原实例在候选失败时仍可继续工作。
  function changeRules(next: Map<string, Rule>) {
    const driver = createHostTriggers(next, triggers?.snapshot(next), false, triggerHost, clock);
    triggers?.close();
    rules = next;
    triggers = driver;
    triggers?.onAvailable?.(scheduler.revision, scheduler.available(), false);
  }

  function withoutAttachment(owned: Rule[], removed: string[]) {
    const next = new Map(rules);
    for (const rule of owned) next.delete(rule.key);
    if (!removed.length) return next;
    const withdrawn = new Set(removed);
    for (const rule of next.values()) {
      if (rule.actions.some(name => withdrawn.has(name))) fail(409, "仍有规则引用要移除的动作，请先取消对应订阅");
    }
    return next;
  }

  async function attach(input: unknown, confirm?: string, dev = false) {
    const plan = await attachments.stage(input, confirm, dev);
    try {
      const { preview, grant, current, contracts } = plan;
      const name = grant.target.name;
      const next = withoutAttachment(current?.rules ?? [], preview.removed);
      addRules(next, grant.rules);
      // 预览和确认检查同一份声明。规则引用错误时，连候选模块的顶层代码也不执行。
      checkRules(next.values(), { candidates: contracts });
      if (!dev && confirm === undefined) return { preview };
      if (preview.previous === preview.revision && grant.actions.every(key => catalog.cached(key, grant.revisions[key]))) {
        attachments.errors.delete(name);
        return { preview };
      }
      const commit = await plan.activate();
      changeRules(next);
      commit();
      attachments.watch(grant, reload);
      return { preview: structuredClone(preview) };
    } finally {
      await plan.dispose();
    }
  }

  function reload(name: string) {
    if (closing || failed) return;
    void serial(async () => {
      const current = attachments.active.get(name);
      if (!current?.target.dev) return;
      try {
        await attach(current.target, undefined, true);
      } catch {
        attachments.errors.set(name, "自动重载失败，保留原绑定；请检查实现或重新预览授权");
        return;
      }
      await publish("attach");
    }).catch(() => { /* 关闭或保存失败后不再接入 */ });
  }

  // 上报方只取得处理回执。仅管理员需要展开完整的规则、批次和插件状态。
  async function report(action: "observe" | "event", input: Json) {
    if (!object(input)) fail(400, "上报参数需要对象");
    const { source, object: target, sequence, value, dryRun, ...extra } = input;
    if (Object.keys(extra).length || (action === "event" && "value" in input)) fail(400, "不支持的上报参数");
    const sourceName = nameOf(source, "source");
    const objectName = nameOf(target, "object");
    if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 0
      || (action === "observe" && (typeof value !== "number" || !Number.isFinite(value)))
      || (dryRun !== undefined && typeof dryRun !== "boolean")) fail(400, "需要非负整数 sequence、有效观测值和可选布尔 dryRun");
    const matches = triggers?.sources(action, sourceName, objectName);
    if (!matches?.length) fail(404, "未启用此来源与对象的规则");
    if (dryRun) return { dryRun: true };
    if (advanceSequence(sequences, action, sourceName, objectName, sequence)) {
      const at = clock?.now() ?? Date.now();
      await publish(action, matches.map(match => ({ ...match, version: sequence, at, value: typeof value === "number" ? value : undefined })));
    }
    return { accepted: true };
  }

  async function manage(action: string, input: Json) {
    if (!object(input)) fail(400, "管理参数需要对象");
    const keys = Object.keys(input);
    function fields(...allowed: string[]) {
      if (keys.some(key => !allowed.includes(key))) fail(400, "不支持的管理参数");
    }
    switch (action) {
      case "inspect":
        fields();
        return inspect();
      case "preview-attach":
      case "attach": {
        const { revision, ...target } = input;
        const expected = action === "attach" ? nameOf(revision, "revision") : undefined;
        let result;
        try {
          result = await attach(target, expected);
        } catch (error) {
          fail(409, error instanceof Error ? error.message : "请核对项目来源与接入修订");
        }
        if (action === "attach") await publish("attach");
        return { ...inspect(), ...result };
      }
      case "detach": {
        fields("name");
        const name = nameOf(input.name, "name");
        const current = attachments.active.get(name);
        if (!current) fail(404, "未接入项目");
        changeRules(withoutAttachment(current.rules, current.actions));
        attachments.detach(name);
        break;
      }
      case "subscribe": {
        try {
          const spec = asJson(input, "订阅");
          const rule = subscription(spec);
          if (subscriptions.get(rule.name)?.key === rule.key) return inspect();
          const next = new Map(rules);
          addRules(next, [rule]);
          checkRules([rule]);
          changeRules(next);
          subscriptions.set(rule.name, { key: rule.key, spec });
        } catch (error) {
          fail(400, error instanceof Error ? error.message : "请核对订阅参数");
        }
        break;
      }
      case "unsubscribe": {
        fields("name");
        const name = nameOf(input.name, "name");
        const registered = subscriptions.get(name);
        if (!registered) fail(404, "订阅不存在，清单规则请停用或移除项目");
        const next = new Map(rules);
        next.delete(registered.key);
        changeRules(next);
        subscriptions.delete(name);
        break;
      }
      case "pause-trigger":
      case "resume-trigger":
      case "disable-trigger":
      case "enable-trigger": {
        fields("name");
        const name = nameOf(input.name, "name");
        if (!triggers?.control(name, action)) fail(404, "未配置该触发规则");
        if (action === "enable-trigger") triggers.onAvailable?.(scheduler.revision, scheduler.available(), false);
        break;
      }
      case "observe":
      case "event": {
        const receipt = await report(action, input);
        return receipt.dryRun ? { ...inspect(), dryRun: true } : inspect();
      }
      case "restore-fault": {
        fields("name");
        const name = nameOf(input.name, "name");
        if (!faults.access.stopped(name)) fail(409, "该依赖没有待恢复的故障停发");
        try {
          await faults.restore(name);
        } catch (error) {
          throw failed ?? error;
        }
        return inspect();
      }
      case "lease": {
        const previous = scheduler.revision;
        const result = scheduler.externalLease(input);
        // 先前的 queued 快照写入期间也可能获配。只有包含获配版本的保存成功后才能对外确认。
        if (previous !== scheduler.revision || (result.status === "granted" && scheduler.lastGrantRevision > savedRevision)) {
          await publish(action);
        }
        return result;
      }
      case "cancel-usage": {
        fields("id");
        const id = nameOf(input.id, "id");
        const status = scheduler.cancelUsage(id);
        if (status === "cancelled") await publish(action);
        return { id, status };
      }
      case "pause-limit":
      case "resume-limit": {
        fields("name");
        const name = nameOf(input.name, "name");
        if (!Object.hasOwn(limits, name)) fail(404, "共享额度不存在");
        scheduler.pauseLimit(name, action === "pause-limit");
        break;
      }
      case "set-limit": {
        fields("name", "value", "limit", "dryRun");
        const name = nameOf(input.name, "name");
        if (!Object.hasOwn(limits, name)) fail(404, "共享额度不存在");
        const value = "value" in input ? input.value : input.limit;
        if (("limit" in input && "value" in input) || typeof value !== "number" || !Number.isSafeInteger(value)
          || value < 0 || ("dryRun" in input && typeof input.dryRun !== "boolean")) fail(400, "调额参数无效");
        if (input.dryRun) return { ...inspect(), dryRun: true, proposed: { [name]: value } };
        if (limits[name] === value) return inspect();
        scheduler.setLimit(name, value);
        limits[name] = value;
        break;
      }
      case "register": {
        fields("name", "alias");
        const name = nameOf(input.name, "name");
        if (attachments.owner(name)) fail(409, "请按接入入口切换项目动作");
        const alias = nameOf(input.alias, "alias");
        try {
          if (!await catalog.register(name, alias, candidate => {
            checkRules(rules.values(), { candidates: new Map([[name, candidate]]), allowMissing: true });
          })) return inspect();
        } catch {
          fail(409, "注册失败：请核对受信别名、模块、版本、额度和触发规则");
        }
        break;
      }
      case "unload": {
        fields("name");
        const name = nameOf(input.name, "name");
        if (attachments.owner(name)) fail(409, "请按接入入口移除项目动作");
        if (!catalog.active.delete(name)) fail(404, "实例未注册");
        break;
      }
      case "cleanup":
        fields("id");
        return cleanup(get(nameOf(input.id, "id")));
      default: fail(404, "未知管理动作");
    }
    await publish(action);
    return inspect();
  }

  // 只查规则授权的动作。预览、接入和单独换版可用候选契约覆盖当前绑定，预检不改变生效版本。
  function checkRules(selected: Iterable<Rule>, { candidates, allowMissing = false }: {
    candidates?: Contracts; allowMissing?: boolean;
  } = {}) {
    for (const rule of selected) {
      if (candidates && !rule.actions.some(name => candidates.has(name))) continue;
      const versions = triggerVersions(rule);
      const authorized = new Map<string, Omit<Binding, "plugin">>();
      for (const action of rule.actions) {
        const binding = candidates?.get(action) ?? catalog.lookup(action, versions[action]);
        if (binding) authorized.set(action, binding);
      }
      try {
        // 缺件时不能猜测原动作的槽位或数据边界，仍校验已知候选的额度约束。
        if (authorized.size < rule.actions.length) {
          if (!allowMissing) throw new Error("缺少已授权动作：" + rule.actions.filter(name => !authorized.has(name)).join("、"));
          checkAlertQuota(rule, authorized);
          continue;
        }
        for (const object of rule.objects) {
          const at = rule.when.kind === "time" ? rule.when.at : 0;
          const value = rule.when.kind === "threshold" ? 0 : undefined;
          const batch = triggerBatch(rule, { rule: rule.key, object, occurrence: 1, at }, versions, authorized, value);
          // 占位值不能替实际输入作 Schema 判定。
          for (const item of batch.items) {
            const error = missing(item.task, authorized, batch.versions, catalog);
            if (error) throw new Error(error);
          }
        }
      } catch (cause) {
        throw new Error("triggers." + rule.name + " 预检失败：" + (cause instanceof Error ? cause.message : "请核对规则"), { cause });
      }
    }
  }
  checkRules(rules.values(), { allowMissing: recovering });
  try {
    triggers?.onAvailable?.(scheduler.revision, scheduler.available(), false);
    for (const batch of batches.values()) dispatch(batch);
    bindingsChanged();
    if (!saved || triggers) await serial(() => publish(saved ? "recover" : "init"));
  } catch (error) {
    clearInterval(timer);
    triggers?.close();
    for (const controller of active.values()) controller.abort("shutdown");
    await runtime.drain();
    throw error;
  }
  for (const grant of attachments.active.values()) attachments.watch(grant, reload);

  // 自动交接绝不调用手动关闭的 abort/finally 路径。完整检查点和插件释放成功前保留状态锁。
  async function retire() {
    if (!idle || closing || retiring || failed || active.size || scheduler.hasExternalWork || idle.inspect().blockers.length) {
      throw new Error("宿主仍有活动，不能空闲退出");
    }
    retiring = true;
    await tail;
    await runtime.drain();
    await persist("idle");
    triggers?.close();
    attachments.close();
    await catalog.close();
    await store.close({ checkpoint: false });
    notify("idle-exit");
  }

  async function close() {
    idle?.close();
    triggers?.close();
    clearInterval(timer);
    try {
      await tail;
      attachments.close();
      triggers?.close();
      for (const controller of active.values()) controller.abort("shutdown");
      await runtime.drain();
      await checkpoint("close");
    } finally {
      try {
        await catalog.close();
      } finally {
        await store.close();
      }
    }
  }

  return {
    submit: (id: string, request: Json) => serial(() => submit(id, request)),
    query: (id: string) => serial(() => view(get(id))),
    list: (offset: number, limit: number) => serial(() => {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) fail(400, "分页参数无效");
      if (offset >= batches.size) return { offset, limit, total: batches.size, items: [] };
      const page: Batch[] = [];
      let skip = offset;
      for (const batch of batches.values()) {
        if (skip-- > 0) continue;
        page.push(batch);
        if (page.length === limit) break;
      }
      const index = callsByItem(scheduler.inspect(new Set(page.map(batch => batch.id))));
      const items = page.map(batch => view(batch, index));
      return { offset, limit, total: batches.size, items };
    }),
    control: (id: string, op: Operation, item?: string) => serial(() => control(id, op, item)),
    manage: (action: string, input: Json) => serial(() => manage(action, input)),
    report: (action: "observe" | "event", input: Json) => serial(() => report(action, input)),
    slots: () => serial(() => Object.fromEntries([...catalog.bindings()].map(([name, binding]) => {
      const slots = [...slotsOf(binding)];
      return [name, binding.opaque?.length ? { slots, opaque: [...binding.opaque] } : slots];
    }))),
    subscribe(listener: (event: Event) => void) {
      if (retiring || closing) fail(503, "宿主正在关闭");
      listeners.add(listener);
      idle?.block("listener", true);
      return () => {
        const removed = listeners.delete(listener);
        idle?.block("listener", listeners.size > 0);
        return removed;
      };
    },
    retire,
    close: () => closing ??= close(),
  };
}
