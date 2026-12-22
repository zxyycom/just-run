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
import {
  isStringArray, object, type Binding, type CallStatus, type Json, type Quotas, type Registry, type Schedule, type Task,
} from "./model.ts";
import { predecessors, readRelations, validateRelations, type Relations } from "./relations.ts";
import { expandRequest, readQuotas } from "./request.ts";
import { compileResourceDemand } from "./resource-policy.ts";
import { createRuntime, UnconfirmedCall, type Call } from "./runtime.ts";
import { checkAdmissionVersion, createScheduler } from "./scheduler.ts";
import { openStore, prepareSnapshot } from "./store.ts";
import { readRules, requestFor, triggerRule, type Rule } from "./trigger-rules.ts";

type Operation = "pause" | "resume" | "stop" | "rerun" | "cleanup";
type Terminal = { status: "done"; result: Json } | { status: "failed" | "cancelled"; error: string };
type Outcome = Terminal | { status: "unconfirmed"; error: string; keyChild?: string[] };
type Status = "queued" | "running" | "paused" | Outcome["status"];
type Item = { task: Task; paused?: boolean; stopping?: boolean; outcome?: Outcome };
type PauseScope = { batchId: string; submissionId: string; items: string[]; status: "waiting" | "released" };
type Activation = { status: "held" } | {
  status: "active"; intentDigest: string; queueRevision?: number; pause?: PauseScope;
};
type Batch = {
  id: string; digest: string; versions: Versions; schedule: Schedule; items: Item[];
  submissionId: string; activation?: Activation;
  paused?: boolean; rerun?: boolean;
  trigger?: { name: string; object: string; round: number; at: number };
};
type HostedItem = { batch: Batch; item: Item };
type Settlement = HostedItem & { outcome: Outcome };
type SharedSettlement = HostedItem & { at: string; outcome: Terminal };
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

function position(batchId: string, itemId: string) {
  return JSON.stringify([batchId, itemId]);
}

function unsettled({ outcome }: Item) {
  return !outcome || outcome.status === "unconfirmed";
}

const stopped = Object.freeze({ status: "cancelled", error: "已停止" } as const);
const unconfirmedCall = Object.freeze({ status: "unconfirmed", error: "调用结果未确认，请按原身份核对" } as const);

function callFailed(item: Item): Terminal {
  return { status: "failed", error: "$" + item.task.action + " 调用失败" };
}

// 关系只属于托管计划，不传入调度票、组合子批或共享调用的原单策略。
function resourceSchedule({ relations, ...policy }: Schedule) {
  return policy;
}

// 剩余计数和反向索引均可从计划和终态重建。按项的声明顺序登记同一前置的后继。
function indexRelations(items: readonly Item[], relations: Relations, finish: (item: Item, outcome: Terminal) => void) {
  const waiting = new Map<Item, number>();
  const successors = new Map<string, { item: Item; required: boolean }[]>();
  for (const item of items) {
    const id = item.task.id;
    if (!Object.hasOwn(relations, id) || !unsettled(item)) continue;
    let count = 0;
    for (const { kind, id: source } of predecessors(relations[id])) {
      const edges = successors.get(source);
      const edge = { item, required: kind === "dependsOn" };
      if (edges) edges.push(edge);
      else successors.set(source, [edge]);
      count++;
    }
    if (count) waiting.set(item, count);
  }
  // 失败可以提前确定阻断。阻断也是终态，迭代处理长链，观察者仍逐项等齐。
  function advance(changed: readonly Item[]) {
    const settled = changed.filter(item => !unsettled(item));
    const ready: Item[] = [];
    for (const source of settled) {
      const id = source.task.id;
      waiting.delete(source);
      const edges = successors.get(id);
      if (!edges) continue;
      successors.delete(id);
      for (const { item, required } of edges) {
        const left = waiting.get(item);
        if (!left || item.outcome) continue;
        if (required && source.outcome?.status !== "done") {
          finish(item, { status: "failed", error: "前置项 " + id + " 未成功，已阻断" });
          settled.push(item);
        } else if (left === 1) {
          waiting.delete(item);
          ready.push(item);
        } else waiting.set(item, left - 1);
      }
    }
    return ready;
  }
  advance(items);
  return {
    waiting: (item: Item) => waiting.has(item), advance,
    hasSuccessors: (id: string) => successors.has(id),
  };
}

function terminalOutcome(item: Item, fact?: Call["state"]): Terminal | undefined {
  if (!fact) return;
  const { status } = fact;
  switch (status) {
    case "done": return { status: "done", result: fact.result };
    case "cancelled": return stopped;
    case "failed": return callFailed(item);
    case "unconfirmed": case "queued": case "running": return;
    default: throw new Error("未知调用状态：" + (status satisfies never));
  }
}

// 调用可能已结算，但进程在宿主写回执前退出。求键时根记录也可能尚未建立。
function recoveredOutcome(item: Item, fact?: Call["state"], keyChild?: Call["state"]): Outcome | undefined {
  const terminal = terminalOutcome(item, fact);
  if (terminal) return terminal;
  if (item.stopping) return { status: "unconfirmed", error: "停止中断，须核对原调用" };
  if (fact?.status === "unconfirmed") return unconfirmedCall;
  // 只有明确中断在求键的项才能借原槽位重进。子调用可能已由别批接回；仍由父动作重新求键。
  if (!fact && (!keyChild || keyChild.status === "unconfirmed")) return item.outcome;
}

// 当前等待者退出时，共享调用可能仍在运行；不能把等待者的停止直接套到原单上。
function rejectedOutcome(item: Item, status: CallStatus | undefined, cause: unknown): Outcome {
  if (status === "queued" && cause instanceof UnconfirmedCall) {
    return { status: "unconfirmed", error: "等待原单绑定恢复，未派发" };
  }
  if (status === undefined && cause instanceof UnconfirmedCall) {
    return cause.keyChild ? { ...unconfirmedCall, keyChild: cause.keyChild } : unconfirmedCall;
  }
  if (status === "unconfirmed" || (status === "running" && !item.stopping)) return unconfirmedCall;
  return item.stopping ? stopped : callFailed(item);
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

function readPause(value: unknown): PauseScope {
  if (!object(value) || Object.keys(value).some(key => !["batchId", "submissionId", "items"].includes(key))
    || !isStringArray(value.items) || !value.items.length || new Set(value.items).size !== value.items.length) {
    fail(400, "pause 需要 batchId、submissionId 和无重复的非空 items");
  }
  return { batchId: nameOf(value.batchId, "pause.batchId"), submissionId: nameOf(value.submissionId, "pause.submissionId"),
    items: value.items.map(id => nameOf(id, "pause.items")), status: "waiting" };
}

function savedActivation(value: unknown, revision: unknown) {
  if (!object(value)) throw new Error("批次激活记录无效");
  if (value.status === "held" && Object.keys(value).length === 1) return;
  if (value.status !== "active" || typeof value.intentDigest !== "string") throw new Error("批次激活意向无效");
  if ("orderRevision" in value) throw new Error("不支持旧版激活意向");
  const { queueRevision, pause } = value;
  if (queueRevision === undefined && pause === undefined) return;
  if (typeof queueRevision !== "number" || !Number.isSafeInteger(queueRevision) || queueRevision < 0 ||
      typeof revision !== "number" || queueRevision > revision) throw new Error("批次激活的队列修订无效");
  if (pause === undefined) return;
  if (!object(pause) || (pause.status !== "waiting" && pause.status !== "released")) throw new Error("插队回接状态无效");
  const { status, ...scope } = pause;
  readPause(scope);
}

// 编号只在本次快照内有效。0 引用同一份快照的 catalog.active；其余修订随最后一个引用一起退出。
function saveBatches(active: Versions, batches: Iterable<Batch>) {
  const index = new Map<Versions, number>([[active, 0]]);
  const revisions: Versions[] = [];
  const plans: Relations[] = [];
  const rows = Array.from(batches, batch => {
    let id = index.get(batch.versions);
    if (id === undefined) {
      id = revisions.push(batch.versions);
      index.set(batch.versions, id);
    }
    const { schedule } = batch;
    if (!schedule.relations) return { ...batch, versions: id };
    const relations = plans.push(schedule.relations) - 1;
    return { ...batch, versions: id, schedule: { ...schedule, relations } };
  });
  // 关系计划在接管后固定。放在快照开头，结算项变化时可复用这段正文和摘要进度。
  return { plans: plans.length ? plans : undefined, batches: rows, revisions };
}

function snapshot(value: unknown): (Saved & { checksum: string }) | undefined {
  if (value === undefined) return;
  if (!object(value) || value.format !== 1 || !object(value.data)
    || value.checksum !== hash("sha256", JSON.stringify(value.data))) throw new Error("状态文件格式或摘要错误");
  const { limits, catalog, batches, revisions, plans, scheduler, calls, faults, triggers, subscriptions, sequences } = value.data;
  if ("orderRevision" in value.data || "order" in value.data) throw new Error("不支持旧版托管改序记录");
  if (plans !== undefined && !Array.isArray(plans)) throw new Error("托管关系计划需要数组");
  if (sequences !== undefined && !sequenceTable(sequences)) throw new Error("来源序号无效");
  if (subscriptions !== undefined && !Array.isArray(subscriptions)) throw new Error("订阅记录需要数组");
  if (faults === undefined) throw new Error("状态文件缺少故障快照");
  if (!Array.isArray(batches) || !object(scheduler) || !Array.isArray(calls)) throw new Error("状态文件缺少托管记录");
  checkAdmissionVersion(scheduler);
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
  // 还没有原调用的队列位置只能属于未结算的托管项，不能被挂到另一批或已结束的任务上。
  if (!Array.isArray(scheduler.staged)) throw new Error("状态文件缺少待绑定位置");
  const staged = new Map<string, string>();
  for (const row of scheduler.staged) {
    if (!object(row) || typeof row.batchId !== "string" || typeof row.id !== "string" || typeof row.action !== "string") {
      throw new Error("调度快照待绑定位置格式错误");
    }
    staged.set(position(row.batchId, row.id), row.action);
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
    nameOf(batch.submissionId, "submissionId");
    if ("priority" in batch.schedule) throw new Error("托管批次不支持 schedule.priority");
    if (batch.activation !== undefined) {
      savedActivation(batch.activation, object(scheduler.state) && scheduler.state.revision);
    }
    if (staged.size) {
      for (const item of batch.items) {
        const at = position(batch.id, item.task.id);
        if (staged.get(at) === item.task.action && unsettled(item)) staged.delete(at);
      }
    }
    const plan = batch.schedule.relations;
    if (plan !== undefined) {
      if (!plans || typeof plan !== "number" || !Number.isSafeInteger(plan) || plan < 0 || plan >= plans.length) {
        throw new Error("批次引用的关系计划不存在");
      }
      const itemIds = new Set<string>();
      for (const { task } of batch.items) {
        if (itemIds.has(task.id)) throw new Error(batch.id + "：托管快照中任务项重复：" + task.id);
        itemIds.add(task.id);
      }
      const relations = readRelations(plans[plan]);
      validateRelations(itemIds, relations);
      batch.schedule.relations = relations;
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
  if (staged.size) throw new Error("调度快照待绑定位置缺少对应的未结算任务");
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
        if (!unsettled(item) && (!held.size || !held.has(position(id, item.task.id)))) continue;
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
  // 外部票在构建调度器时即可接回；同一队列中的内部票要等绑定和原调用核对完毕。
  const releaseRecovery = saved && scheduler.holdDispatch();
  scheduler.setHandoff(handoff);
  // 恢复插件绑定可能让出事件循环；在排队票重新派发前记住原快照的版本。
  let savedRevision = scheduler.revision;
  function originFor(id: string, childOf?: string) {
    const batch = batches.get(childOf ?? id);
    // 独立组合子批没有宿主批次行，只能使用调度器已核验且尚未清理的原策略。
    const schedule = childOf === undefined ? batch && resourceSchedule(batch.schedule) : scheduler.registeredPolicy(id);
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
  const unresolved = new Map<string, HostedItem>();
  let confirmed = indexCalls(initial).calls;
  const plans = new WeakMap<Batch, ReturnType<typeof indexRelations>>();
  for (const batch of batches.values()) {
    for (const { task, outcome } of batch.items) {
      if (outcome?.status !== "done") continue;
      const fact = confirmed.get(position(batch.id, task.id));
      if (fact?.status !== "done" || !isDeepStrictEqual(fact.result, outcome.result)) {
        throw new Error("完成回执与原调用结果不一致");
      }
    }
  }
  if (saved?.catalog.versions.some(pin => pin.grant)) await attachments.restore(catalog.attached(pendingBindings(initial)));
  // 必须先核验动态授权和原绑定。只补撤未获配的独占票，并让下方回执核对读到撤销后的调用事实。
  let restoredStop = false;
  for (const batch of batches.values()) {
    for (const { task, stopping } of batch.items) {
      if (stopping !== true) continue;
      const state = runtime.restoreStop(batch.id, task, catalog.bindings(batch.versions), scheduler.withdrawInitial);
      if (state) {
        confirmed.set(position(batch.id, task.id), state);
        restoredStop = true;
      }
    }
  }
  const active = new Map<Item, AbortController>();
  // 只跟踪有后继的活动根项。null 表示仍在执行，归还原票后才需要暂缓下一次派发。
  const handingOff = new Map<string, (() => void) | null>();
  const deferred = new Set<Item>();
  // 只持久化插队批的意向。反向索引区分逐项手动暂停和各次尚未结算的插队。
  const pausedBy = new Map<Item, Set<string>>();
  const unavailable = new Map<Item, string>();
  const listeners = new Set<(event: Event) => void>();
  let revision = 0;
  let failed: Error | undefined;
  let closing: Promise<void> | undefined;
  let tail = Promise.resolve();
  let persisted = saved?.checksum ?? "";
  let previous: ReturnType<typeof prepareSnapshot> | undefined;
  let writing = Promise.resolve();
  let pendingCalls: Promise<void> | undefined;
  let capturedProgress = runtime.progressRevision;
  let timer: NodeJS.Timeout | undefined;
  let retiring = false;

  // 随活动项启停进度保存。仅有历史记录时不保留轮询定时器。
  function workChanged() {
    idle?.block("work", !!active.size || !!deferred.size || !!unavailable.size || !!unresolved.size);
    if (deferred.size) idle?.block("paused", true);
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
      const { plans, ...savedBatches } = saveBatches(state.active, batches.values());
      const data = {
        plans, limits, catalog: { ...state, attachments: attachments.snapshot() }, ...savedBatches,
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
        idle.block("paused", (active.size > 0 || deferred.size > 0)
          && (data.scheduler.blocks.length > 0 || data.scheduler.pausedLimits.length > 0));
        bindingsChanged();
      }
      const snapshot = prepareSnapshot(data, previous);
      previous = snapshot;
      const { checksum } = snapshot;
      if (checksum === persisted && kind !== "idle") return await writing;
      persisted = checksum;
      // 暂停是在线核对完整快照的边界；其余变更只等本次增量提交。
      writing = store.saveSnapshot(snapshot, { checkpoint: kind === "pause" || kind === "close" || kind === "idle" }).then(async () => {
        savedRevision = data.scheduler.state.revision;
        const { calls, settled } = indexCalls(data.calls);
        confirmed = calls;
        // 保存可能正在控制队列内，不能在这里等待下一次串行结算。
        if (settled.length) void serial(() => reconcileShared(settled)).catch(() => { /* 关闭时由原单恢复 */ });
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
    return Map.groupBy(rows, row => position(row.batchId, row.id));
  }

  function paused(batch: Batch, item: Item) {
    return batch.activation?.status === "held" || batch.paused || item.paused || pausedBy.has(item);
  }

  function view(batch: Batch, index = callsByItem(scheduler.inspect(new Set([batch.id])))) {
    const { id } = batch;
    const plan = plans.get(batch);
    const statuses = new Set<Status>();
    const items = batch.items.map(item => {
      const { task } = item;
      const owners = pausedBy.get(item);
      const error = unavailable.get(item);
      const outcome = error ? { status: "unconfirmed" as const, error } : item.outcome;
      const at = position(id, task.id);
      const calls = index.get(at) ?? [];
      const fact = confirmed.get(at);
      const running = fact?.status === "running" || calls.some(call => call.status === "running");
      const status: Status = outcome?.status ?? (paused(batch, item) ? "paused" : running ? "running" : "queued");
      // 等前置的项仍显示 queued，但不能让 wait 一直越过真正的暂停或待核对项。
      if (status !== "queued" || !plan?.waiting(item)) statuses.add(status);
      return { id: task.id, action: task.action, version: catalog.publicVersion(task.action, batch.versions[task.action]), status,
        ...(owners && { pausedBy: [...owners] }),
        ...(outcome?.status === "unconfirmed" ? { error: outcome.error } : structuredClone(outcome)), reasons: calls.flatMap(c => c.reasons),
        ...(fact?.report !== undefined ? { progress: structuredClone(fact.report) } : {}) };
    });
    const order: Status[] = ["running", "queued", "paused", "unconfirmed", "failed", "cancelled", "done"];
    return { id, submissionId: batch.submissionId, status: order.find(s => statuses.has(s))!, items,
      ...(batch.activation && { activation: structuredClone(batch.activation) }),
      ...(batch.trigger && { trigger: { ...batch.trigger } }) };
  }

  // 同键调用可由别批甚至嵌套位置接回。复用已落盘的位置索引，只通知仍待核对的根项。
  function indexCalls(snapshot: readonly Call[]) {
    const calls = new Map<string, Call["state"] & { report?: Json }>();
    const settled: SharedSettlement[] = [];
    let queued = false, running = false, unconfirmed = false;
    for (const { state, positions, report } of snapshot) {
      queued ||= state.status === "queued";
      running ||= state.status === "running";
      unconfirmed ||= state.status === "unconfirmed";
      const fact = { ...state, report };
      for (const at of Object.keys(positions)) {
        calls.set(at, fact);
        if (!unresolved.size) continue;
        const waiting = unresolved.get(at);
        if (!waiting) continue;
        const outcome = terminalOutcome(waiting.item, state);
        if (outcome) settled.push({ ...waiting, at, outcome });
      }
    }
    idle?.block("queued", queued);
    idle?.block("running", running);
    idle?.block("unconfirmed", unconfirmed);
    return { calls, settled };
  }

  function reconcileShared(settled: readonly SharedSettlement[]) {
    // 多份在途快照可能包含同一终态。只接回仍在等该位置的原项。
    const changes = settled.filter(({ at, item }) => unresolved.get(at)?.item === item);
    for (const { at, item } of changes) {
      unresolved.delete(at);
      unavailable.delete(item);
    }
    if (changes.length) return settle(changes);
  }

  function recordOutcome(batch: Batch, item: Item, outcome: Outcome) {
    item.outcome = outcome;
    if (outcome.status === "unconfirmed") {
      unresolved.set(position(batch.id, item.task.id), { batch, item });
    } else {
      delete item.stopping;
      scheduler.discard(batch.id, item.task.id);
    }
  }

  // 先确认同一轮的所有回执，再按批推进关系。保存失败或关闭时不派发后继。
  async function settle(changes: readonly Settlement[]) {
    let groups: Map<Batch, Item[]> | undefined;
    for (const { batch, item, outcome } of changes) {
      recordOutcome(batch, item, outcome);
      if (outcome.status === "unconfirmed" || (!plans.has(batch) && !waitingPause(batch))) continue;
      groups ??= new Map();
      const items = groups.get(batch);
      if (items) items.push(item);
      else groups.set(batch, [item]);
    }
    const ready: { batch: Batch; items: Item[] }[] = [];
    for (const [batch, changed] of groups ?? []) {
      const items = plans.get(batch)?.advance(changed);
      if (items?.length) ready.push({ batch, items });
    }
    workChanged();
    await publish("settle");
    for (const batch of groups?.keys() ?? []) await releaseIfSettled(batch);
    for (const { batch, items } of ready) dispatch(batch, items);
  }

  function prepareRelations(batch: Batch) {
    const { relations } = batch.schedule;
    if (relations) {
      plans.set(batch, indexRelations(batch.items, relations, (item, outcome) => recordOutcome(batch, item, outcome)));
    }
  }

  // 不在归还时预测解锁集合：可能同轮归还多个前置，也可能失败沿关系传播后才放行观察者。
  // 共享调用按每个根等待位置交接。各自确认回执并发起本轮登记后再开闸，不等待异步求键。
  function handoff(batchId: string, id: string) {
    if (!handingOff.size) return;
    const at = position(batchId, id);
    if (handingOff.get(at) === null) handingOff.set(at, scheduler.holdDispatch());
  }

  function reconcile(batch: Batch) {
    scheduler.policyFor(batch.id, resourceSchedule(batch.schedule));
    for (const item of batch.items) {
      if (!unsettled(item)) continue;
      const at = position(batch.id, item.task.id);
      const child = item.outcome?.status === "unconfirmed" && item.outcome.keyChild;
      const keyChild = isStringArray(child) && child.length
        ? confirmed.get(JSON.stringify([batch.id, item.task.id, ...child])) : undefined;
      const outcome = recoveredOutcome(item, confirmed.get(at), keyChild);
      if (outcome) recordOutcome(batch, item, outcome);
      else if (item.outcome) delete item.outcome;
    }
    prepareRelations(batch);
  }

  function dispatch(batch: Batch, candidates: Item[] = batch.items, { bindings, pendingChildren }: {
    bindings?: Registry; pendingChildren?: ReadonlySet<string>;
  } = {}) {
    if (closing || failed || retiring) return;
    const plan = plans.get(batch);
    const policy = scheduler.registeredPolicy(batch.id) ?? scheduler.policyFor(batch.id, resourceSchedule(batch.schedule));
    for (const item of candidates) {
      if (item.outcome || item.stopping || active.has(item) || plan?.waiting(item) || unavailable.has(item)) continue;
      // 待激活连求键也不能开始。暂停则只拦新工作：求键中的子调用可能先于根票落盘，仍须按原位置接回。
      if (batch.activation?.status === "held" || (paused(batch, item) && !runtime.status(batch.id, item.task.id)
        && !pendingChildren?.has(position(batch.id, item.task.id)))) {
        deferred.add(item);
        continue;
      }
      deferred.delete(item);
      bindings ??= catalog.bindings(batch.versions);
      const error = missing(item.task, bindings, batch.versions, catalog);
      if (error) {
        unavailable.set(item, error);
        if (runtime.status(batch.id, item.task.id)) unresolved.set(position(batch.id, item.task.id), { batch, item });
        continue;
      }
      const controller = new AbortController();
      active.set(item, controller);
      const predecessor = plan?.hasSuccessors(item.task.id) && position(batch.id, item.task.id);
      if (predecessor) handingOff.set(predecessor, null);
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
        cause => rejectedOutcome(item, runtime.status(batch.id, item.task.id), cause),
      ).then(outcome => serial(async () => {
        active.delete(item);
        if (outcome.status === "unconfirmed") {
          // 排队等待发布期间，别的等待方可能已经接回同一调用并写入终态。
          const at = position(batch.id, item.task.id);
          outcome = terminalOutcome(item, confirmed.get(at)) ?? outcome;
        }
        const release = predecessor && handingOff.get(predecessor);
        if (predecessor) handingOff.delete(predecessor);
        await settle([{ batch, item, outcome }]);
        if (release) setImmediate(release);
      })).catch(() => { /* 关闭时按调用快照接续；保存失败已锁死宿主 */ });
    }
    workChanged();
  }

  // 预检失败不登记。手动提交返回具体原因，自动触发按原绑定是否可用决定是否保留待办。
  function stage(batch: Batch, registry: Registry): string | undefined {
    const tasks = batch.items.map(item => item.task);
    try {
      preflight(tasks, registry);
      scheduler.check(tasks, registry, batch.id, resourceSchedule(batch.schedule));
      scheduler.stage(batch.id, tasks, batch.schedule);
    } catch (error) {
      return error instanceof Error ? error.message : "整批预检失败";
    }
    prepareRelations(batch);
    batches.set(batch.id, batch);
  }

  async function accept(batch: Batch, bindings: Registry) {
    const error = stage(batch, bindings);
    if (error !== undefined) fail(400, error);
    await checkpoint("submit");
    dispatch(batch, batch.items, { bindings });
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
    return { id, submissionId: randomUUID(), digest: digest(request), versions, items, schedule, trigger: { name: rule.name, object, round, at } };
  }

  async function submit(id: string, input: Json, held = false) {
    nameOf(id, "id");
    const request = asJson(input, "请求");
    const fingerprint = digest(request);
    const prior = batches.get(id);
    if (prior) {
      if (prior.digest !== fingerprint || !!prior.activation !== held) fail(409, "提交号已用于其他内容或提交方式");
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
    return accept({ id, submissionId: randomUUID(), digest: fingerprint, versions, ...expanded,
      ...(held && { activation: { status: "held" } }) }, bindings);
  }

  function checkWaiting(batch: Batch, item: Item, mode: "pause" | "order") {
    const id = item.task.id;
    const status = runtime.status(batch.id, id);
    // 异步求键时根票尚未创建，但嵌套动作可能已派发。可移动其位置，不接管这段等待。
    if (mode === "pause" && status === undefined && active.has(item)) {
      fail(409, position(batch.id, id) + "：调用已开始，请核对原单");
    }
    if (item.outcome || item.stopping || unavailable.has(item) || !scheduler.canReorder(batch.id, id, status, mode)) {
      fail(409, position(batch.id, id) + (mode === "pause" ? "：已获配、已退出或无法确认仍在等待，不能插队暂停"
        : "：仅可调整待派发项或等待中的额度申请"));
    }
  }

  // 修订和请求身份均来自同一次 inspect。宿主核对接管身份，内核验证最终拓扑和仍在队的原票。
  function changeQueue({ revision, move }: Record<string, Json>, pause?: PauseScope) {
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) fail(400, "revision 需要非负安全整数");
    if (revision !== scheduler.revision) fail(409, "队列修订已变化，请重新 inspect");
    const waiting = pause && pauseTargets(pause);
    if (waiting) {
      for (const item of waiting.items) checkWaiting(waiting.batch, item, "pause");
      if (move === undefined) {
        // 核对等待时可能兑现到期申请。没有 move 时，须自行复核内核修订。
        if (revision !== scheduler.revision) fail(409, "队列修订已变化，请重新 inspect");
        return waiting;
      }
    }
    if (!Array.isArray(move) || !move.length) fail(400, "move 需要非空的相对移动数组");
    const indexed = new Map<string, Map<string, Item>>();
    const targets = new Set<string>();
    function ref(value: unknown) {
      if (!object(value) || (value.kind !== "start" && value.kind !== "usage") ||
          Object.keys(value).some(k => !["batchId", "id", "submissionId", "key", "kind"].includes(k) &&
            !(value.kind === "usage" && (k === "run" || k === "requestId")))) fail(400, "move 需要 inspect 中的 ref");
      const batchId = nameOf(value.batchId, "ref.batchId");
      const id = nameOf(value.id, "ref.id");
      const key = nameOf(value.key, "ref.key");
      const batch = get(batchId);
      if (nameOf(value.submissionId, "ref.submissionId") !== batch.submissionId) fail(409, "队列位置的接管身份已变化");
      let items = indexed.get(batchId);
      if (!items) indexed.set(batchId, items = new Map(batch.items.map(item => [item.task.id, item])));
      checkWaiting(batch, items.get(id) ?? fail(404, "队列任务项不存在：" + position(batchId, id)), "order");
      return value.kind === "start" ? { batchId, id, key, kind: value.kind } as const
        : { batchId, id, key, kind: value.kind, run: nameOf(value.run, "ref.run"),
            requestId: nameOf(value.requestId, "ref.requestId") } as const;
    }
    const moves = move.map(row => {
      if (!object(row) || Object.keys(row).length !== 2 || !("target" in row) || !("before" in row || "after" in row)) {
        fail(400, "move 每项需要 target 及 before 或 after 之一");
      }
      const target = ref(row.target);
      if (targets.has(target.key)) fail(400, "move 包含重复的目标");
      targets.add(target.key);
      return "before" in row ? { target, before: ref(row.before) } : { target, after: ref(row.after) };
    });
    try {
      scheduler.move(revision, moves);
    } catch (cause) {
      fail(409, cause instanceof Error ? cause.message : "队列位置失效或违反拓扑约束");
    }
    return waiting;
  }

  function waitingPause(batch: Batch) {
    const pause = batch.activation?.status === "active" && batch.activation.pause;
    if (pause && pause.status === "waiting") return pause;
  }

  function pauseTargets(pause: PauseScope) {
    const batch = get(pause.batchId);
    if (batch.submissionId !== pause.submissionId || batch.activation?.status === "held") {
      fail(409, "插队目标不是原已入队批次，请核对接管身份");
    }
    const ids = new Set(pause.items);
    const items = batch.items.filter(item => ids.has(item.task.id));
    if (items.length !== ids.size) fail(404, "插队暂停项不存在");
    return { batch, items };
  }

  function blockFor(source: Batch, { batch, items }: ReturnType<typeof pauseTargets>) {
    if (batch === source) fail(409, "插队不能暂停自身");
    for (const item of items) {
      const owners = pausedBy.get(item) ?? new Set<string>();
      owners.add(source.id);
      pausedBy.set(item, owners);
      scheduler.block(batch.id, item.task.id);
    }
  }

  // 与改序、解除等待共用落盘边界。保存失败后宿主停发，不能再打开派发闸门。
  async function startDeferred(kind: string, batch: Batch, items: Item[]) {
    const ready = deferred.size ? items.filter(item => deferred.has(item) && !paused(batch, item)) : [];
    const release = scheduler.holdDispatch();
    await checkpoint(kind);
    if (ready.length) dispatch(batch, ready);
    setImmediate(release);
  }

  // 先确认插队批结算，再解除自己的范围。两次保存间中断，恢复时仍从 waiting 接回。
  async function releaseIfSettled(source: Batch) {
    const pause = waitingPause(source);
    if (!pause || closing || source.items.some(unsettled)) return;
    const { batch, items } = pauseTargets(pause);
    for (const item of items) {
      const owners = pausedBy.get(item)!;
      owners.delete(source.id);
      if (owners.size) continue;
      pausedBy.delete(item);
      if (!item.paused) scheduler.unblock(batch.id, item.task.id);
    }
    pause.status = "released";
    await startDeferred("release", batch, items);
  }

  // 激活和重跑都是新工作。只使用接管时冻结、现在仍获准启动的绑定，不能借用旧单的接续权。
  function authorizedBindings(batch: Batch, items: readonly Item[]) {
    const versions = catalog.rerunVersions(batch.versions);
    const bindings = catalog.bindings(versions);
    if (items.some(({ task }) => missing(task, bindings, versions, catalog))) return;
    return { versions, bindings };
  }

  async function activate(input: Record<string, Json>) {
    const batch = get(nameOf(input.batchId, "batchId"));
    if (batch.submissionId !== nameOf(input.submissionId, "submissionId") || !batch.activation) {
      fail(409, "不是原待激活批次，请核对提交回执");
    }
    const intentDigest = digest(input);
    if (batch.activation.status === "active") {
      if (batch.activation.intentDigest !== intentDigest) fail(409, "批次已按其他意向激活");
      return view(batch);
    }
    if (batch.items.some(item => item.stopping || item.outcome)) fail(409, "待激活计划已停止，请核对原批次");
    const { versions } = authorizedBindings(batch, batch.items) ?? fail(409, "原动作已退出授权或不可用，无法激活");
    const pause = "pause" in input ? readPause(input.pause) : undefined;
    // 不让出控制队列：全部校验通过后才移动，随后把等待归属与激活意向保存到同一份宿主快照。
    const combined = !!pause || "move" in input;
    if (combined) {
      const waiting = changeQueue(input, pause);
      if (waiting) blockFor(batch, waiting);
    } else if ("revision" in input) fail(400, "revision 需要配合 move 或 pause");
    batch.versions = versions;
    batch.activation = { status: "active", intentDigest, ...(combined && { queueRevision: scheduler.revision }),
      ...(pause && { pause }) };
    await startDeferred("activate", batch, batch.items);
    return view(batch);
  }

  async function cleanup(batch: Batch) {
    const { id } = batch;
    if (batch.items.some(item => pausedBy.has(item)) || waitingPause(batch)) fail(409, "插队尚未回接，不能清理原批次");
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
      if (batch.activation?.status === "held") fail(409, "未激活的计划不能重跑");
      const relations = batch.schedule.relations;
      if (target !== undefined && relations && Object.hasOwn(relations, target)) {
        const names = Array.from(predecessors(relations[target]), edge => edge.id);
        if (names.length) fail(409, target + " 有前置项 " + names.join("、") + "，请整批重跑");
      }
      if (items.some(unsettled)) fail(409, "仅可重跑已结算项");
      const { versions, bindings } = authorizedBindings(batch, items) ?? fail(409, "原动作已退出授权或不可用，请按当前绑定重新提交");
      const next = randomUUID();
      return accept({
        id: next, submissionId: randomUUID(), rerun: true, digest: digest([id, next]), versions,
        schedule: target === undefined ? batch.schedule : resourceSchedule(batch.schedule),
        items: items.map(({ task }) => ({ task })),
      }, bindings);
    }
    if (op !== "pause" && op !== "resume" && op !== "stop") fail(400, "不支持的控制动作");
    const selected = items.filter(i => !i.stopping && (!i.outcome || (op === "stop" && unsettled(i))));
    const scope = target === undefined ? batch : items[0];
    // 原项退出后仍可解除其暂停范围，不能把仍被引用的嵌套调用锁死。
    if (!selected.length && !(op === "resume" && scope.paused)) return view(batch);
    if (op === "stop") {
      const cancelled: Item[] = [];
      for (const item of selected) {
        if (item.outcome || active.has(item) || runtime.status(id, item.task.id)) {
          item.stopping = true;
        } else {
          deferred.delete(item);
          unavailable.delete(item);
          recordOutcome(batch, item, stopped);
          cancelled.push(item);
        }
      }
      // 整批先标记再传播，不能把同批正在取消的观察者当作新工作。
      const ready = plans.get(batch)?.advance(cancelled);
      workChanged();
      if (cancelled.length) await publish(op);
      else await checkpoint(op);
      for (const item of selected) active.get(item)?.abort();
      if (cancelled.length) await releaseIfSettled(batch);
      if (ready?.length) dispatch(batch, ready);
      return view(batch);
    }
    if (op === "pause") {
      scope.paused = true;
      scheduler.block(id, target);
      await checkpoint(op);
    } else {
      delete scope.paused;
      if (target === undefined || !pausedBy.has(items[0])) scheduler.unblock(id, target);
      await startDeferred(op, batch, selected);
    }
    return view(batch);
  }

  function inspect() {
    const items = scheduler.inspect();
    const { revision, entries } = scheduler.admissionQueue();
    const queue = { revision, entries: entries.map(({ path, status, reasons, ...identity }) => {
      const batch = path.length === 2 && batches.get(identity.batchId);
      if (!batch) return { ...identity, status, reasons };
      return { ref: { ...identity, submissionId: batch.submissionId }, status, reasons };
    }) };
    return {
      queueVersion: 1, queue,
      limits: { ...limits }, pausedLimits: scheduler.pausedLimits(), usage: scheduler.usage(), items,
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
      case "activate":
        fields("batchId", "submissionId", "revision", "move", "pause");
        return activate(input);
      case "reorder": {
        fields("revision", "move");
        changeQueue(input);
        const release = scheduler.holdDispatch();
        await checkpoint(action);
        release();
        return inspect();
      }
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
    const pendingChildren = new Set<string>();
    for (const [at, fact] of confirmed) {
      if (fact.status !== "running" && fact.status !== "queued") continue;
      // 调用位置已经由 createRuntime 校验，嵌套位置的前两段是宿主批号和项名。
      const path: unknown = JSON.parse(at);
      if (!isStringArray(path) || path.length < 2) throw new Error("调用快照位置错误");
      if (path.length > 2) pendingChildren.add(position(path[0], path[1]));
    }
    const returns = [];
    for (const batch of batches.values()) {
      reconcile(batch);
      const pause = waitingPause(batch);
      if (pause) {
        blockFor(batch, pauseTargets(pause));
        returns.push(batch);
      }
    }
    if (restoredStop) await checkpoint("stop");
    for (const batch of returns) await releaseIfSettled(batch);
    triggers?.onAvailable?.(scheduler.revision, scheduler.available(), false);
    for (const batch of batches.values()) dispatch(batch, batch.items, { pendingChildren });
    bindingsChanged();
    if (!saved || triggers) await serial(() => publish(saved ? "recover" : "init"));
    if (releaseRecovery) setImmediate(releaseRecovery);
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
    submitHeld: (id: string, request: Json) => serial(() => submit(id, request, true)),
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
