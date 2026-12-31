import { hash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { advanceSequence } from "@just-run/events";
import { openAttachments } from "../state/attachments.ts";
import { TriggerDriver, type TriggerClock, type TriggerObservation, type TriggerRecord } from "@just-run/execution/triggers";
import { asJson, digest } from "@just-run/contracts/json";
import { nested, slotsOf } from "@just-run/contracts/slots";
import { preflight } from "@just-run/schema/preflight";
import { isCatalogState, openCatalog, type CatalogState, type Versions } from "../state/catalog.ts";
import { readDocument } from "@just-run/dsl/document";
import { readFaultState, type FaultState, checkAdmissionVersion, createScheduler } from "@just-run/execution/host";
import {
  readControl, readControlRecords, readSelection, validId, type ControlRecord, type ExecutionControl, type RerunRecord,
} from "./control.ts";
import {
  queueVersion, readActivation, readQueueChange, type Activation, type HostedReference, type WaitScope,
} from "./queue.ts";
import { createHostTriggers, type TriggerHost } from "./triggers.ts";
import { createBatchEvents, restoreBatchEvents, type BatchEventQuery } from "./batch-events.ts";
import {
  isStringArray, isUnsettledCall, object, type Binding, type CallStatus, type Json, type Quotas,
  type Registry, type ResourcePolicy, type Schedule, type Task, type TaskRelations, readQuotas,
} from "@just-run/contracts";
import { predecessors, readRelations, validateRelations, type Relations, compileResourceDemand } from "@just-run/execution/policy";
import { expandRequest } from "@just-run/dsl/request";
import { createRuntime, UnconfirmedCall, type Call } from "@just-run/execution";
import { openStore, prepareSnapshot } from "../state/store.ts";
import { readRules, requestFor, triggerRule, type Rule } from "./trigger-rules.ts";

type Operation = ExecutionControl["op"] | "cleanup";
type Terminal = { status: "done"; result: Json } | { status: "failed" | "cancelled"; error: string };
type Unconfirmed = { status: "unconfirmed"; error: string };
type Outcome = Terminal | (Unconfirmed & { keyChild?: string[] });
type ItemState = Terminal | Unconfirmed | { status: "queued" | "running" | "paused" };
type Status = ItemState["status"];
const batchStatusOrder: Status[] = ["running", "queued", "paused", "unconfirmed", "failed", "cancelled", "done"];
type Item = { task: Task; taskId: string; executionId: string; stopping?: boolean; outcome?: Outcome };
type Batch = {
  id: string; digest: string; versions: Versions; schedule: Schedule; items: Item[];
  submissionId: string; activation?: Activation;
  rerun?: boolean;
  trigger?: { name: string; object: string; round: number; at: number };
};
type Submission = Omit<Batch, "submissionId" | "activation" | "items" | "rerun"> & (
  | { rerun?: never; items: { task: Task; taskId?: never }[]; activation?: { status: "held" } }
  | { rerun: true; items: Pick<Item, "task" | "taskId">[]; activation?: never }
);
type HostedItem = { batch: Batch; item: Item };
type Settlement = HostedItem & { outcome: Outcome };
type SharedSettlement = HostedItem & { at: string; outcome: Terminal };
type Saved = {
  limits: Quotas; catalog: CatalogState; batches: Batch[]; controls: ControlRecord[]; calls: Json;
  batchEvents?: unknown;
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

// 恢复时不能把未知状态当作已失败的终态，进而放行观察者或重跑。
function isOutcome(value: unknown): value is Outcome {
  if (!object(value)) return false;
  switch (value.status) {
    case "done": return "result" in value;
    case "cancelled": case "failed": return typeof value.error === "string";
    case "unconfirmed": return typeof value.error === "string" && (value.keyChild === undefined || isStringArray(value.keyChild));
    default: return false;
  }
}

const stopped = Object.freeze({ status: "cancelled", error: "已停止" } as const);
const unconfirmedCall = Object.freeze({ status: "unconfirmed", error: "调用结果未确认，请按原身份核对" } as const);

function callFailed(item: Item): Terminal {
  return { status: "failed", error: "$" + item.task.action + " 调用失败" };
}

// 关系只属于托管计划，不传入调度票、组合子批或共享调用的原单策略。
function resourceSchedule({ relations, ...policy }: Schedule): ResourcePolicy {
  return policy;
}

function location({ batch, item }: HostedItem) {
  return { batchId: batch.id, id: item.task.id };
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
  if (!object(value) || (value.format !== 1 && value.format !== 3) || !object(value.data)
    || value.checksum !== hash("sha256", JSON.stringify(value.data))) throw new Error("状态文件格式或摘要错误");
  const { limits, catalog, batches, revisions, plans, scheduler, calls, faults, triggers, subscriptions, sequences, batchEvents } = value.data;
  if ((value.format === 3) !== (batchEvents !== undefined)) throw new Error("状态版本与批次事件窗口不符");
  if ("orderRevision" in value.data || "order" in value.data) throw new Error("不支持旧版托管改序记录");
  if (plans !== undefined && !Array.isArray(plans)) throw new Error("托管关系计划需要数组");
  if (sequences !== undefined && !sequenceTable(sequences)) throw new Error("来源序号无效");
  if (subscriptions !== undefined && !Array.isArray(subscriptions)) throw new Error("订阅记录需要数组");
  if (faults === undefined) throw new Error("状态文件缺少故障快照");
  if (!Array.isArray(batches) || !object(scheduler) || !Array.isArray(calls)) throw new Error("状态文件缺少托管记录");
  // 先拒绝旧协议，不能把缺少接管身份的旧批次误报为新快照损坏。
  checkAdmissionVersion(scheduler);
  const controls = readControlRecords(value.data.controls);
  const queueRevision = object(scheduler.state) ? scheduler.state.revision : undefined;
  // 旧版逐批内联绑定；新旧表均须引用已登记的 pin，原件是否可用另行核对。
  const archived = revisions === undefined ? batches.map(batch => object(batch) && batch.versions) : revisions;
  if (!Array.isArray(archived) || !isCatalogState(catalog, archived)) throw new Error("托管目录或批次绑定修订无效");
  for (const table of archived) Object.freeze(table);
  const tables = [catalog.active, ...archived];
  const inline = revisions === undefined ? new Map<string, unknown>([[JSON.stringify(catalog.active), catalog.active]]) : undefined;
  const ids = new Set<string>();
  for (const batch of batches) {
    if (!object(batch) || typeof batch.id !== "string" || ids.has(batch.id) || typeof batch.digest !== "string"
      || !object(batch.schedule) || !Array.isArray(batch.items) || !batch.items.length) {
      throw new Error("批次记录不完整或提交号重复");
    }
    if (!validId(batch.id)) throw new Error("快照含无效提交号，请在原版核对并清理");
    if (!validId(batch.submissionId)) throw new Error(batch.id + "：快照缺少有效的接管身份 submissionId");
    if ("paused" in batch) throw new Error(batch.id + "：不能按执行控制协议读取旧的整批暂停");
    if (batch.rerun !== undefined && typeof batch.rerun !== "boolean") throw new Error(batch.id + "：快照重跑标记无效");
    const plan = batch.schedule.relations;
    const taskIds = new Set<string>();
    const itemIds = plan === undefined ? undefined : new Set<string>();
    for (const item of batch.items) {
      if (!object(item) || !object(item.task) || typeof item.task.id !== "string") {
        throw new Error(batch.id + "：快照缺少有效的任务项");
      }
      const { taskId, executionId } = item;
      const id = item.task.id;
      if (!validId(taskId) || !validId(executionId)) throw new Error(position(batch.id, id) + "：缺少有效的任务身份或执行引用");
      if ("paused" in item) throw new Error(position(batch.id, id) + "：不能按执行控制协议读取旧的单项暂停");
      if (item.stopping !== undefined && typeof item.stopping !== "boolean") throw new Error(position(batch.id, id) + "：快照停止标记无效");
      if (item.outcome !== undefined && !isOutcome(item.outcome)) throw new Error(position(batch.id, id) + "：快照执行结果无效");
      if (taskIds.has(taskId)) throw new Error(batch.id + "：批次任务身份重复：" + taskId);
      if (itemIds?.has(id)) throw new Error(batch.id + "：托管快照中任务项重复：" + id);
      taskIds.add(taskId);
      itemIds?.add(id);
    }
    if (batch.activation !== undefined) batch.activation = readActivation(batch.activation, queueRevision);
    if (itemIds) {
      if (!plans || typeof plan !== "number" || !Number.isSafeInteger(plan) || plan < 0 || plan >= plans.length) {
        throw new Error("批次引用的关系计划不存在");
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
  return { checksum: value.checksum, limits: readQuotas(limits, "状态 limits", "limits"), catalog, batches, controls,
    scheduler, calls, faults, triggers, subscriptions, sequences, batchEvents };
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
  const executions = new Map<string, HostedItem>();
  const positions = new Map<string, HostedItem>();
  // 终态项和事件只读，查询交付副本，重跑创建新项。弱引用不延长清理、轮转后旧行的寿命。
  const immutableRows = new WeakMap<object, string | null>();
  // 仅用于识别整批首次结算，避免每结束一项就重扫整批。重开时从托管项重建。
  const remaining = new WeakMap<Batch, number>();
  const controls = new Map(saved?.controls.map(command => [command.id, command]));
  function indexBatch(batch: Batch) {
    let pending = 0;
    for (const item of batch.items) {
      if (unsettled(item)) pending++;
      else immutableRows.set(item, null);
      const at = position(batch.id, item.task.id);
      if (executions.has(item.executionId) || positions.has(at)) throw new Error("托管执行引用或位置重复：" + at);
      const entry = { batch, item };
      executions.set(item.executionId, entry);
      positions.set(at, entry);
    }
    remaining.set(batch, pending);
  }
  // 原请求仍可重放时保留查重依据；源单已清理但重跑结果完整时仍可续查。
  function keepControl(command: ControlRecord) {
    return command.executionIds.every(id => executions.has(id))
      || command.op === "rerun" && command.results.every(id => executions.has(id));
  }
  for (const batch of batches.values()) indexBatch(batch);
  const events = createBatchEvents(saved?.batchEvents === undefined ? undefined
    : restoreBatchEvents(saved.batchEvents, saved.batches, id => {
      const batch = batches.get(id);
      return batch && {
        submissionId: batch.submissionId, active: batch.activation?.status === "active", settled: remaining.get(batch) === 0,
      };
    }));
  for (const command of controls.values()) {
    if (!keepControl(command)) throw new Error(command.id + "：控制凭据缺少执行引用");
    if (command.op !== "rerun") continue;
    for (const [index, id] of command.results.entries()) {
      const source = executions.get(command.executionIds[index]);
      const result = executions.get(id);
      if (result && (!result.batch.rerun || source && (source.item.taskId !== result.item.taskId || source === result))) {
        throw new Error(command.id + "：重跑凭据与任务身份不符：" + id);
      }
    }
  }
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
      let submission;
      try {
        submission = triggerBatch(rule, record, versions, bindings, value);
      } catch {
        return rejection();
      }
      if (batches.has(submission.id)) throw new Error("触发身份与已有批次冲突");
      const batch = stage(submission, bindings);
      return "error" in batch ? rejection() : { id: batch.id };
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
      if (key && origin && isUnsettledCall(state.status)) {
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
  for (const { callId, childBatchOf, origin, state } of initial) {
    if (childBatchOf !== undefined && batches.has(callId)) throw new Error("托管快照中提交号与内部组合子批冲突");
    // 托管根项先登记位置才会创建原调用。只查原位置，不能要求共享引用、嵌套和子批也各占一位。
    const path = origin?.path;
    if (state.status === "queued" && path?.length === 2 && batches.has(path[0]) && !scheduler.hasRegistration(callId)) {
      throw new Error(position(path[0], path[1]) + "：排队原调用缺少调度登记");
    }
  }
  const unresolved = new Map<string, HostedItem>();
  let terminalPositionRevision: number | undefined;
  let confirmed = indexCalls(initial, runtime.positionRevision).calls;
  // 各表由所属组件解码。增量连续仍不能证明跨表一致，须在接回原单或撤票前核对。
  const staged = new Map<string, string>();
  for (const { kind, key, batchId, id, action } of scheduler.registrations()) {
    switch (kind) {
      case "call":
        if (!runtime.hasCall(key)) throw new Error("调度票据缺少对应的原调用");
        break;
      case "external":
        if (runtime.hasCall(key)) throw new Error("外部额度票据与原调用冲突");
        break;
      case "staged":
        staged.set(position(batchId, id), action);
        break;
      default: throw new Error("未知调度登记：" + (kind satisfies never));
    }
  }
  for (const batch of batches.values()) {
    for (const item of batch.items) {
      const { task, outcome } = item;
      const at = position(batch.id, task.id);
      if (unsettled(item)) {
        const action = staged.get(at);
        // 复用已有调用时会撤掉多余位置。两者都没有，就会在恢复时另排到队尾。
        if (action !== undefined) {
          if (action !== task.action) throw new Error(at + "：待绑定位置与托管动作不一致");
          staged.delete(at);
        } else if (!confirmed.has(at)) throw new Error(at + "：未结算任务缺少待绑定位置或原调用");
        if (batch.activation?.status === "held" && confirmed.has(at)) throw new Error(at + "：待激活任务已有原调用");
      }
      if (outcome?.status === "done") {
        const fact = confirmed.get(at);
        if (fact?.status !== "done" || !isDeepStrictEqual(fact.result, outcome.result)) {
          throw new Error(at + "：完成回执与原调用结果不一致");
        }
      }
      const settled = unsettled(item) ? undefined : outcome?.status === "done";
      if (scheduler.settled(batch.id, task.id) !== settled) throw new Error(at + "：调度位置与执行结算不符");
    }
    scheduler.validatePlan(batch.id, batch.items.map(item => item.task), batch.schedule);
  }
  if (staged.size) throw new Error("调度快照待绑定位置缺少对应的未结算任务");
  const pendingReleases = checkHolds();
  if (saved?.catalog.versions.some(pin => pin.grant)) await attachments.restore(catalog.attached(pendingBindings(initial)));
  // 必须先核验动态授权和原绑定。只补撤未获配的独占票，并让下方回执核对读到撤销后的调用事实。
  let restoredStop = false;
  for (const batch of batches.values()) {
    for (const { task, stopping } of batch.items) {
      if (stopping !== true) continue;
      const state = runtime.restoreStop(batch.id, task, catalog.bindings(batch.versions));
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
      const positionRevision = runtime.positionRevision;
      const data = {
        plans, batchEvents: events.snapshot(), limits, catalog: { ...state, attachments: attachments.snapshot() }, ...savedBatches,
        controls: [...controls.values()],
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
          && (scheduler.hasBlocks || data.scheduler.pausedLimits.length > 0));
        bindingsChanged();
      }
      const snapshot = prepareSnapshot(data, previous, immutableRows);
      previous = snapshot;
      const { checksum } = snapshot;
      if (checksum === persisted && kind !== "idle") return await writing;
      persisted = checksum;
      // 暂停是在线核对完整快照的边界；其余变更只等本次增量提交。
      writing = store.saveSnapshot(snapshot, { checkpoint: kind === "pause" || kind === "close" || kind === "idle" }).then(async () => {
        events.commit(data.batchEvents);
        savedRevision = data.scheduler.state.revision;
        // 仅已确认的整表终态不会再换状态或报告。写入期间可能新增待核对项，仍须按原序通知。
        if (positionRevision !== terminalPositionRevision || unresolved.size) {
          const { calls, settled } = indexCalls(data.calls, positionRevision);
          confirmed = calls;
          // 保存可能正在控制队列内，不能在这里等待下一次串行结算。
          if (settled.length) void serial(() => reconcileShared(settled)).catch(() => { /* 关闭时由原单恢复 */ });
        }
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

  function paused(batch: Batch, item: Item, owners = scheduler.holdSources(batch.id, item.task.id)) {
    return batch.activation?.status === "held" || scheduler.isPaused(batch.id)
      || scheduler.isPaused(batch.id, item.task.id) || owners.length > 0;
  }

  function itemView(batch: Batch, item: Item, index: ReturnType<typeof callsByItem>) {
    const { task, taskId, executionId, outcome } = item;
    const owners = scheduler.holdSources(batch.id, task.id);
    const error = unavailable.get(item);
    const at = position(batch.id, task.id);
    const calls = index.get(at) ?? [];
    const fact = confirmed.get(at);
    // 求键的中断位置只用于恢复，不属于公开回执。
    let state: ItemState;
    if (error !== undefined) state = { status: "unconfirmed", error };
    else if (outcome?.status === "done") state = { status: "done", result: structuredClone(outcome.result) };
    else if (outcome) state = { status: outcome.status, error: outcome.error };
    else if (paused(batch, item, owners)) state = { status: "paused" };
    else {
      const running = fact?.status === "running" || calls.some(call => call.status === "running");
      state = { status: running ? "running" : "queued" };
    }
    return {
      id: task.id, taskId, executionId, action: task.action, version: catalog.publicVersion(task.action, batch.versions[task.action]),
      ...state, ...(owners.length && { pausedBy: owners }), reasons: calls.flatMap(c => c.reasons),
      ...(fact?.report !== undefined && { progress: structuredClone(fact.report) }),
    };
  }

  function view(batch: Batch, index = callsByItem(scheduler.inspect(new Set([batch.id])))) {
    const { id } = batch;
    const statuses = new Set<Status>();
    const items = batch.items.map(item => {
      const row = itemView(batch, item, index);
      // 等前置的项仍显示 queued，但不能让 wait 一直越过真正的暂停或待核对项。
      if (row.status !== "queued" || scheduler.isReady(id, item.task.id)) statuses.add(row.status);
      return row;
    });
    const status = batchStatusOrder.find(s => statuses.has(s));
    if (!status) throw new Error(id + "：批次缺少可确定状态的任务项");
    return { id, submissionId: batch.submissionId, status, items,
      ...(batch.activation && { activation: structuredClone(batch.activation) }),
      ...(batch.trigger && { trigger: { ...batch.trigger } }) };
  }

  function select(ids: readonly string[]) {
    return ids.map(id => executions.get(id) ?? fail(404, "执行引用不存在：" + id));
  }

  function selectedView(selected: HostedItem[]) {
    const index = callsByItem(scheduler.inspect(undefined, selected.map(location)));
    return { items: selected.map(({ batch, item }) => ({
      batchId: batch.id, submissionId: batch.submissionId, ...itemView(batch, item, index),
    })) };
  }

  function controlView(command: ControlRecord) {
    const { id, op, executionIds } = command;
    const selected = op === "rerun"
      ? command.results.map(ref => executions.get(ref) ?? fail(410, "重跑结果已清理，不能再次执行该操作"))
      : select(executionIds);
    return { id, op, ...selectedView(selected) };
  }

  // 同键调用可由别批甚至嵌套位置接回。复用已落盘的位置索引，只通知仍待核对的根项。
  function indexCalls(snapshot: readonly Call[], positionRevision: number) {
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
    terminalPositionRevision = queued || running || unconfirmed ? undefined : positionRevision;
    return { calls, settled };
  }

  function reconcileShared(settled: readonly SharedSettlement[]) {
    // 多份在途快照可能包含同一终态。只接回仍在等该位置的原项。
    const changes = settled.filter(({ at, item }) => unresolved.get(at)?.item === item);
    if (changes.length) return settle(changes);
  }

  function recordOutcome(batch: Batch, item: Item, outcome: Outcome) {
    const pending = unsettled(item);
    item.outcome = outcome;
    if (outcome.status === "unconfirmed") {
      unresolved.set(position(batch.id, item.task.id), { batch, item });
    } else {
      if (pending) {
        const left = remaining.get(batch)! - 1;
        remaining.set(batch, left);
        if (!left) events.record("settled", batch);
      }
      delete item.stopping;
      immutableRows.set(item, null);
      if (unresolved.size) unresolved.delete(position(batch.id, item.task.id));
      unavailable.delete(item);
      deferred.delete(item);
    }
  }

  function atPosition({ batchId, id }: { batchId: string; id: string }) {
    const at = position(batchId, id);
    const entry = positions.get(at);
    if (!entry) throw new Error("调度位置缺少托管执行：" + at);
    return entry;
  }

  // 同一轮的直接终态一起交给内核。成功前置失败时，直接停止优先于派生阻断。
  function advance(changes: readonly Settlement[]) {
    const settled = [];
    for (const row of changes) {
      const { outcome } = row;
      if (outcome.status !== "unconfirmed") settled.push({ ...location(row), ok: outcome.status === "done" });
    }
    const { ready, blocked, released } = settled.length ? scheduler.outcomes(settled) : { ready: [], blocked: [], released: [] };
    for (const { batch, item, outcome } of changes) recordOutcome(batch, item, outcome);
    for (const row of blocked) {
      const { batch, item } = atPosition(row);
      recordOutcome(batch, item, { status: "failed", error: "前置项 " + row.by + " 未成功，已阻断" });
    }
    return { ready: ready.map(atPosition), released };
  }

  function dispatchSelection(selected: HostedItem[]) {
    for (const [batch, group] of Map.groupBy(selected, row => row.batch)) dispatch(batch, group.map(row => row.item));
  }

  async function settle(changes: readonly Settlement[], kind = "settle") {
    const { ready, released } = advance(changes);
    const release = released.length ? scheduler.holdDispatch() : undefined;
    workChanged();
    await publish(kind);
    if (release && !closing) {
      const targets = confirmRelease(released);
      await checkpoint("release");
      for (const target of targets) if (deferred.has(target.item)) ready.push(target);
      setImmediate(release);
    }
    dispatchSelection(ready);
  }

  // 不在归还时预测解锁集合：可能同轮归还多个前置，也可能失败沿关系传播后才放行观察者。
  // 共享调用按每个根等待位置交接。runtime.run 用微任务登记调用；交接、恢复和解除等待
  // 都在本轮微任务结束后才恢复派发，不等可能依赖额度的异步求键。
  function handoff(batchId: string, id: string) {
    if (!handingOff.size) return;
    const at = position(batchId, id);
    if (handingOff.get(at) === null) handingOff.set(at, scheduler.holdDispatch());
  }

  function reconcile(batch: Batch, changes: Settlement[]) {
    scheduler.policyFor(batch.id, resourceSchedule(batch.schedule));
    for (const item of batch.items) {
      if (!unsettled(item)) continue;
      const at = position(batch.id, item.task.id);
      const child = item.outcome?.status === "unconfirmed" && item.outcome.keyChild;
      const keyChild = isStringArray(child) && child.length
        ? confirmed.get(JSON.stringify([batch.id, item.task.id, ...child])) : undefined;
      const outcome = recoveredOutcome(item, confirmed.get(at), keyChild);
      if (outcome) changes.push({ batch, item, outcome });
      else if (item.outcome) delete item.outcome;
    }
  }

  function dispatch(batch: Batch, candidates: Item[] = batch.items, { bindings, pendingChildren }: {
    bindings?: Registry; pendingChildren?: ReadonlySet<string>;
  } = {}) {
    if (closing || failed || retiring) return;
    const policy = scheduler.registeredPolicy(batch.id) ?? scheduler.policyFor(batch.id, resourceSchedule(batch.schedule));
    for (const item of candidates) {
      if (item.outcome || item.stopping || active.has(item) || !scheduler.isReady(batch.id, item.task.id) || unavailable.has(item)) continue;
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
      const predecessor = scheduler.hasSuccessors(batch.id, item.task.id) && position(batch.id, item.task.id);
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

  // 普通提交、重跑与触发统一预检。跨提交重跑先核完所有原绑定和预算，才一起登记。
  function prepare(submission: Submission, bindings: Registry) {
    const tasks = submission.items.map(item => item.task);
    const { id, schedule, rerun } = submission;
    preflight(tasks, bindings);
    const register = scheduler.check(tasks, bindings, id, resourceSchedule(schedule), { preview: true, freshRoots: rerun });
    const batch: Batch = {
      ...submission, submissionId: randomUUID(),
      items: submission.items.map(({ task, taskId }) => ({ task, taskId: taskId ?? randomUUID(), executionId: randomUUID() })),
    };
    return { register, batch, tasks, bindings };
  }

  function registerBatch({ register, batch, tasks }: ReturnType<typeof prepare>) {
    try {
      register();
      scheduler.stage(batch.id, tasks, batch.schedule);
      indexBatch(batch);
      batches.set(batch.id, batch);
      events.record("accepted", batch);
      return batch;
    } catch (cause) {
      halt("托管计划登记失败，执行已中止", cause);
    }
  }

  function stage(submission: Submission, registry: Registry): Batch | { error: string } {
    let prepared;
    try {
      prepared = prepare(submission, registry);
    } catch (error) {
      return { error: error instanceof Error ? error.message : "整批预检失败" };
    }
    return registerBatch(prepared);
  }

  async function accept(submission: Submission, bindings: Registry) {
    const batch = stage(submission, bindings);
    if ("error" in batch) fail(400, batch.error);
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
    return { id, digest: digest(request), versions, items, schedule, trigger: { name: rule.name, object, round, at } };
  }

  async function submit(id: string, input: Json, held = false) {
    if (!validId(id)) fail(400, "提交号格式错误");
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
    return accept({ id, digest: fingerprint, versions, ...expanded,
      ...(held && { activation: { status: "held" } }) }, bindings);
  }

  function waitingScope(batch: Batch) {
    if (batch.activation?.status !== "active") return;
    const scope = batch.activation.hold ?? batch.activation.pause;
    if (scope?.status === "waiting") return scope;
  }

  // 新等待只认显式选择，旧 pause 仍按原核准计划的所有项解除。两者使用同一种内核限制。
  function waitUntil(source: Batch, scope: WaitScope) {
    if (!("until" in scope)) return source.items.map(item => ({ batch: source, item }));
    const until = select(scope.until);
    if (until.some(row => row.batch !== source)) fail(409, "hold.until 必须引用本次激活计划内的执行");
    return until;
  }

  function waitTargets(source: Batch, scope: WaitScope) {
    if ("executionIds" in scope) {
      const targets = select(scope.executionIds);
      if (targets.some(row => row.batch === source || row.batch.activation?.status === "held")) {
        fail(409, "hold.executionIds 必须引用其他已入队计划的执行");
      }
      return targets;
    }
    const batch = get(scope.batchId);
    if (batch === source || batch.submissionId !== scope.submissionId || batch.activation?.status === "held") {
      fail(409, "插队目标不是原已入队批次，请核对接管身份");
    }
    return scope.items.map(id => positions.get(position(batch.id, id)) ?? fail(404, "插队暂停项不存在：" + id));
  }

  function checkWaiting({ batch, item }: HostedItem) {
    const id = item.task.id;
    const status = runtime.status(batch.id, id);
    // 异步求键时根票尚未创建，但嵌套动作可能已派发。可移动其位置，不接管这段等待。
    if (status === undefined && active.has(item)) fail(409, position(batch.id, id) + "：调用已开始，请核对原单");
    if (item.outcome || item.stopping || unavailable.has(item) || !scheduler.canPause({ batchId: batch.id, id, status })) {
      fail(409, position(batch.id, id) + "：已获配、已退出或无法确认仍在等待，不能插队暂停");
    }
  }

  function checkReference({ batchId, submissionId, id, kind }: HostedReference, byRequest: boolean) {
    if (get(batchId).submissionId !== submissionId) fail(409, "队列位置的接管身份已变化");
    const at = position(batchId, id);
    const { item } = positions.get(at) ?? fail(404, "队列任务项不存在：" + at);
    // 旧意向仍要求来源执行在等。显式按申请移动时，即使首个等待者退出，也只认在队的原引用。
    if (byRequest) return;
    const status = runtime.status(batchId, id);
    const waiting = kind === "usage" ? status === "running" : status === undefined || status === "queued";
    if (!waiting || item.outcome || item.stopping || unavailable.has(item)) {
      fail(409, at + "：仅可调整待派发项或等待中的额度申请");
    }
  }

  function changeQueue(input: Record<string, Json>, source?: Batch) {
    let change;
    try {
      change = readQueueChange(input);
    } catch (cause) {
      fail(400, cause instanceof Error ? cause.message : "队列变更参数无效");
    }
    const { revision, move, byRequest, scope } = change;
    if (revision !== scheduler.revision) fail(409, "队列修订已变化，请重新 inspect");
    let constraints;
    if (source && scope) {
      const until = waitUntil(source, scope).map(location);
      constraints = waitTargets(source, scope).map(target => {
        checkWaiting(target);
        return { ...location(target), source: source.id, until };
      });
    }
    for (const step of move ?? []) {
      checkReference(step.target, byRequest);
      checkReference("before" in step ? step.before : step.after, byRequest);
    }
    // 兑现到期申请可能推进修订，须由调度器在应用变更时复核。
    try {
      if (move) scheduler.move(revision, move, constraints);
      else if (constraints) scheduler.control(constraints, { revision });
    } catch (cause) {
      fail(409, cause instanceof Error ? cause.message : "队列位置失效或违反拓扑约束");
    }
    return scope;
  }

  // 回执记录原核准范围，内核保存剩余条件。恢复只核对二者，没有重新选择或再次暂停。
  function checkHolds() {
    const expected = new Map<string, Map<string, Set<string>>>();
    const released: string[] = [];
    for (const source of batches.values()) {
      const scope = waitingScope(source);
      if (!scope) continue;
      const remaining = new Set<string>();
      for (const { item } of waitUntil(source, scope)) if (unsettled(item)) remaining.add(item.executionId);
      const targets = waitTargets(source, scope);
      if (!remaining.size) {
        // 已保存结算、尚未发布回接时中断。
        released.push(source.id);
        continue;
      }
      for (const { item } of targets) {
        let conditions = expected.get(item.executionId);
        if (!conditions) {
          conditions = new Map();
          expected.set(item.executionId, conditions);
        }
        conditions.set(source.id, remaining);
      }
    }
    for (const [executionId, { batch, item }] of executions) {
      const holds = scheduler.holds(batch.id, item.task.id);
      const conditions = expected.get(executionId);
      if (holds.length !== (conditions?.size ?? 0)) throw new Error(executionId + "：插队等待来源与激活记录不符");
      for (const { source, until } of holds) {
        const remaining = conditions?.get(source);
        if (!remaining || remaining.size !== until.length || until.some(row => !remaining.has(atPosition(row).item.executionId))) {
          throw new Error(executionId + "：插队等待条件与激活记录不符：" + source);
        }
      }
    }
    return released;
  }

  function confirmRelease(released: readonly string[]) {
    const targets: HostedItem[] = [];
    for (const id of released) {
      const source = get(id);
      const scope = waitingScope(source);
      if (!scope) throw new Error(id + "：解除的等待缺少激活记录");
      for (const target of waitTargets(source, scope)) targets.push(target);
      scope.status = "released";
    }
    return targets;
  }

  // 放行、手动恢复与回接都先保存，写入失败后不再打开派发闸门。
  async function startDeferred(kind: string, selected: HostedItem[]) {
    const release = scheduler.holdDispatch();
    await checkpoint(kind);
    if (deferred.size) dispatchSelection(selected.filter(row => deferred.has(row.item)));
    setImmediate(release);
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
    // 不让出控制队列：全部校验通过后才移动，随后把等待归属与激活意向保存到同一份宿主快照。
    if ("move" in input || "pause" in input || "hold" in input) {
      const scope = changeQueue(input, batch);
      const active = { status: "active", intentDigest, queueRevision: scheduler.revision } satisfies Activation;
      if (!scope) batch.activation = active;
      else if ("until" in scope) batch.activation = { ...active, hold: { ...scope, status: "waiting" } };
      else batch.activation = { ...active, pause: { ...scope, status: "waiting" } };
    } else {
      if ("revision" in input || "queueVersion" in input) fail(400, "只有队列变更需要修订或版本");
      batch.activation = { status: "active", intentDigest };
    }
    batch.versions = versions;
    events.record("activated", batch);
    await startDeferred("activate", batch.items.map(item => ({ batch, item })));
    return view(batch);
  }

  async function cleanup(batch: Batch) {
    const { id } = batch;
    if (batch.items.some(item => scheduler.holdSources(id, item.task.id).length) || waitingScope(batch)) fail(409, "插队尚未回接，不能清理原批次");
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
    events.record("removed", batch);
    for (const item of batch.items) {
      immutableRows.delete(item);
      executions.delete(item.executionId);
      positions.delete(position(id, item.task.id));
    }
    for (const [key, command] of controls) if (!keepControl(command)) controls.delete(key);
    await checkpoint("cleanup");
    return { ...prior, removed: true };
  }

  function prepareRerun(batch: Batch, items: Item[]) {
    if (batch.activation?.status === "held") fail(409, "未激活的计划不能重跑");
    if (items.some(unsettled)) fail(409, "仅可重跑已结算项");
    const { versions, bindings } = authorizedBindings(batch, items) ?? fail(409, "原动作已退出授权或不可用，请按当前绑定重新提交");
    const schedule: Schedule = resourceSchedule(batch.schedule);
    const plan = batch.schedule.relations;
    if (plan) {
      const names = new Set(items.map(item => item.task.id));
      const relations: [string, TaskRelations][] = [];
      for (const name of names) {
        if (!Object.hasOwn(plan, name)) continue;
        const missing = [];
        for (const { id } of predecessors(plan[name])) if (!names.has(id)) missing.push(id);
        if (missing.length) fail(409, name + " 缺少前置项 " + missing.join("、") + "，请一起重跑");
        relations.push([name, plan[name]]);
      }
      if (relations.length) schedule.relations = Object.fromEntries(relations);
    }
    const id = randomUUID();
    try {
      return prepare({
        id, rerun: true, digest: digest([batch.id, id]), versions, schedule, items,
      }, bindings);
    } catch (error) {
      fail(409, error instanceof Error ? error.message : "重跑预检失败");
    }
  }

  // 整组通过预检后才登记。各批和操作凭据共同保存，确认后才派发。
  async function commitReruns(prepared: ReturnType<typeof prepare>[], record?: RerunRecord) {
    for (const plan of prepared) registerBatch(plan);
    if (record) controls.set(record.id, record);
    await checkpoint("rerun");
    for (const { batch, bindings } of prepared) dispatch(batch, batch.items, { bindings });
  }

  async function stop(selected: HostedItem[]) {
    const release = scheduler.holdDispatch();
    const cancelled: Settlement[] = [];
    for (const { batch, item } of selected) {
      if (item.outcome || active.has(item) || runtime.status(batch.id, item.task.id)) item.stopping = true;
      else cancelled.push({ batch, item, outcome: stopped });
    }
    if (cancelled.length) await settle(cancelled, "stop");
    else await checkpoint("stop");
    for (const { item } of selected) active.get(item)?.abort();
    setImmediate(release);
  }

  async function controlExecutions(input: unknown) {
    let command;
    try {
      command = readControl(input);
    } catch (cause) {
      fail(400, cause instanceof Error ? cause.message : "执行控制请求无效");
    }
    const { id, op, executionIds } = command;
    const prior = controls.get(id);
    if (prior) {
      if (prior.op !== op || !isDeepStrictEqual(prior.executionIds, executionIds)) fail(409, "控制凭据已用于其他内容");
      return controlView(prior);
    }
    const selected = select(executionIds);
    if (op === "rerun") {
      // 按原单保留预算、关系和授权；按选择的下标写回新执行，不能按分组顺序交付。
      const prepared = [];
      const results: string[] = [];
      for (const [batch, indices] of Map.groupBy(selected.keys(), index => selected[index].batch)) {
        const plan = prepareRerun(batch, indices.map(index => selected[index].item));
        for (const [offset, index] of indices.entries()) results[index] = plan.batch.items[offset].executionId;
        prepared.push(plan);
      }
      const record = { ...command, results };
      await commitReruns(prepared, record);
      return controlView(record);
    }
    for (const { item } of selected) {
      const eligible = op === "stop" ? unsettled(item) : !item.outcome && !unavailable.has(item);
      if (item.stopping || !eligible) fail(409, item.executionId + "：已退出、正在停止或等待核对，不能执行该操作");
    }
    if (op !== "stop") scheduler.control(selected.map(row => ({ ...location(row), remove: op === "resume" })));
    controls.set(id, command);
    switch (op) {
      case "stop": await stop(selected); break;
      case "resume": await startDeferred(op, selected); break;
      case "pause": await checkpoint("pause-executions"); break;
      default: throw new Error("未知执行控制动作：" + (op satisfies never));
    }
    return controlView(command);
  }

  // 原协议的整批手动暂停有独立来源，不等同于按执行进行一次多选。
  async function control(id: string, op: Operation, target?: string) {
    const batch = get(id);
    if (op === "cleanup") {
      if (target !== undefined) fail(400, "清理须指定整批");
      return cleanup(batch);
    }
    const items = target === undefined ? batch.items
      : [positions.get(position(id, target))?.item ?? fail(404, "任务项不存在")];
    if (op === "rerun") {
      const plan = prepareRerun(batch, items);
      await commitReruns([plan]);
      return view(plan.batch);
    }
    if (op !== "pause" && op !== "resume" && op !== "stop") fail(400, "不支持的控制动作");
    const pending = items.filter(item => !item.stopping && (!item.outcome || (op === "stop" && unsettled(item))))
      .map(item => ({ batch, item }));
    if (!pending.length && !(op === "resume" && scheduler.isPaused(id, target))) return view(batch);
    if (op === "stop") await stop(pending);
    else {
      scheduler.control([{ batchId: id, id: target, remove: op === "resume" }]);
      if (op === "pause") await checkpoint(op);
      else await startDeferred(op, pending);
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
      queueVersion, queue,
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
        fields("batchId", "submissionId", "revision", "move", "pause", "hold", "queueVersion");
        return activate(input);
      case "reorder": {
        fields("revision", "move", "queueVersion");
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
    const changes: Settlement[] = [];
    for (const batch of batches.values()) reconcile(batch, changes);
    const { released } = advance(changes);
    if (restoredStop || changes.length) await checkpoint(restoredStop ? "stop" : "settle");
    if (released.length || pendingReleases.length) {
      confirmRelease([...pendingReleases, ...released]);
      await checkpoint("release");
    }
    triggers?.onAvailable?.(scheduler.revision, scheduler.available(), false);
    for (const batch of batches.values()) dispatch(batch, batch.items, { pendingChildren });
    bindingsChanged();
    // 无日志的旧状态也要先保存新起点，再交给读者。存量批次不补造接管或结算。
    if (saved?.batchEvents === undefined || triggers) await serial(() => publish(recovering ? "recover" : "init"));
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
    batchEventTail: () => serial(events.tail),
    batchEvents: (input: BatchEventQuery) => serial(() => events.read(input)),
    list: (offset: number, limit: number, at?: string) => serial(() => {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) fail(400, "分页参数无效");
      if (at !== undefined) events.checkList(at);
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
    controlExecutions: (input: unknown) => serial(() => controlExecutions(input)),
    queryControl: (id: string) => serial(() => {
      if (!validId(id)) fail(400, "操作号格式错误");
      return controlView(controls.get(id) ?? fail(404, "控制凭据不存在"));
    }),
    queryExecutions: (input: unknown) => serial(() => {
      let ids;
      try {
        ids = readSelection(input);
      } catch (cause) {
        fail(400, cause instanceof Error ? cause.message : "执行引用无效");
      }
      return selectedView(select(ids));
    }),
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
