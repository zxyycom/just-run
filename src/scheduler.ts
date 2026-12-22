import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { waiting as isWaiting } from "../vendor/scheduler-core/src/model.ts";
import { State, type Change, type Commit, type Entry, type Ticket, type Uses, type QueuedUsage, type QueueRef,
  type Task as CoreTask } from "../vendor/scheduler-core/src/state.ts";
import { nested } from "./bindings.ts";
import { isStringArray, object, plainObject, type Admission, type CallStatus, type CallWaiter, type Dispatch, type Invocation,
  type Json, type Lease, readQuotas, type Quotas, type RecoveredCall, type Registry, type ResourcePolicy, type Schedule, type Task,
  type UsageCancellation, type UsageOptions } from "./model.ts";
import { compileResourcePolicy, readSchedule } from "./resource-policy.ts";
import { predecessors } from "./relations.ts";

type Shortage = Extract<Admission, { ok: false }>["reasons"][number];
type Event = { revision: number; kind: Change["kind"] };
type External = { owner: string; exceeded?: true };
type LeaseResult = {
  id: string; owner: string;
  status: "missing" | "queued" | "granted" | "exceeded" | "cancelled" | "released";
};
type Origin = Pick<Invocation, "batchId" | "id" | "path" | "action">;
type Item = Origin & (
  | { kind: "staged"; via?: string[] }
  | { kind: "call"; version: string }
  | { kind: "external"; version: string; external: External }
);
type CallItem = Extract<Item, { kind: "call" }>;
type QueueTarget = Pick<Origin, "batchId" | "id"> & { status: CallStatus | undefined; mode: "order" | "pause" };
export type QueueReference = Pick<Origin, "batchId" | "id"> & { key: string } &
  ({ kind: "start" } | { kind: "usage"; run: string; requestId: string });
type Move = { target: QueueReference } & ({ before: QueueReference } | { after: QueueReference });
const unbound = "awaiting-call";
const admissionVersion = 2;

export function checkAdmissionVersion(snapshot: Record<string, unknown>) {
  if (snapshot.admissionVersion !== admissionVersion) throw new Error("调度快照准入版本不支持");
}

const leaseName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(value);

// 宿主快照中只有这种票不对应 Runtime 调用；独立命名空间与普通提交号互斥。
function isExternalTicket(row: Record<string, unknown>): row is Record<string, unknown> & { external: External } {
  return plainObject(row.external) && Object.keys(row.external).every(k => k === "owner" || k === "exceeded")
    && leaseName(row.external.owner) && leaseName(row.id)
    && (row.external.exceeded === undefined || row.external.exceeded === true)
    && row.key === "lease:" + row.id && row.batchId === row.key && row.action === "external-lease"
    && row.version === "1" && Array.isArray(row.path) && row.path.length === 2
    && row.path[0] === row.key && row.path[1] === row.id;
}

function leaseError(statusCode: 400 | 409, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

function readLease(input: unknown) {
  if (!plainObject(input)) return leaseError(400, "lease 需要对象");
  const { op, id, owner, uses } = input;
  if (!leaseName(id) || !leaseName(owner)
    || (op !== "acquire" && op !== "query" && op !== "cancel" && op !== "release")
    || Object.keys(input).some(k => k !== "id" && k !== "owner" && k !== "op" && !(op === "acquire" && k === "uses"))) {
    return leaseError(400, "lease 需要有效的 op、id 和 owner，只有 acquire 接受 uses");
  }
  return { op, id, owner, uses } as const;
}

type Policy = ResourcePolicy & { limits: Quotas };
type Batch = ReturnType<typeof compileResourcePolicy> & { policy: Policy };
type Position = { key: string; path: string[]; ready: boolean };
type Waiters = { total: number; ready: number; roots?: Set<string[]> };
type Pool = { limit: number; used: number };

function include<T>(index: Map<string, Set<T>>, name: string, value: T) {
  let group = index.get(name);
  if (!group) index.set(name, group = new Set());
  group.add(value);
}

function exclude<T>(index: Map<string, Set<T>>, name: string, value: T) {
  const group = index.get(name);
  if (!group?.delete(value)) return false;
  if (!group.size) index.delete(name);
  return true;
}

function scopes([batchId, id]: string[]) {
  return [JSON.stringify([batchId]), JSON.stringify([batchId, id])];
}

function remaining({ limit, used }: Pool) {
  return Math.max(0, limit - used);
}

// 只有前缀由宿主分配。额度名、批次和项名均可包含分隔符。
function reason({ name, used, limit, amount }: Omit<Shortage, "scope">): Shortage {
  const scope = name.startsWith("shared:") ? "shared" : "batch";
  return { name: name.slice(name.indexOf(":") + 1), scope, used, limit, amount };
}

function usageError(id: string, code: "exceeded" | "deadlock" | "cancelled", cause?: unknown) {
  const message = { exceeded: "额度超限", deadlock: "资源等待死锁", cancelled: "额度申请已撤销" };
  return Object.assign(new Error(id + "：" + message[code], { cause }), { code });
}

export function createScheduler(
  limits: Quotas, snapshot?: unknown, onAvailable?: (revision: number, available: Quotas, notify: boolean) => void,
  needsSample?: () => boolean,
) {
  if (snapshot !== undefined && !object(snapshot)) throw new Error("调度快照需要对象");
  if (snapshot) checkAdmissionVersion(snapshot);
  const state = snapshot === undefined ? initialState(limits) : State.restore(snapshot.state, [], "host");
  const quotas: Record<string, Pool> = state.usage().quotas;
  const shared: [string, Pool][] = [];
  for (const [name, pool] of Object.entries(quotas)) {
    if (name.startsWith("shared:")) shared.push([name.slice(7), pool]);
  }
  // 编译只依赖共享池名称，不随容量变化切换原批绑定。
  const sharedNames = Object.freeze(Object.fromEntries(shared.map(([name, pool]) => [name, pool.limit])));
  const batches = new Map<string, Batch>();
  const items = new Map<string, Item>();
  // 清理和查询只认原调用；暂停和恢复还要考虑其他批次的当前等待位置。
  const owners = new Map<string, Set<string>>();
  let handoff: ((batchId: string, id: string) => void) | undefined;
  let dispatchHolds = 0;
  const watching = new Map<string, Set<Position>>();
  // 每批单独清理，undefined 代表暂停整个批次，其他成员是单项暂停。
  const blocked = new Map<string, Set<string | undefined>>();
  const parents = new Map<string, string[]>();
  const pausedPools = new Set<string>();
  const waiters = new Map<string, Waiters>();
  const pending = new Map<string, (PromiseWithResolvers<Ticket> & { resident: boolean }) | "external">();
  let externalActive = 0;
  let lastGrantRevision = 0;
  let leaseBatch: Batch | undefined;
  const rejectQueued = new Map<string, () => void>();
  const requests = new Map<string, (error?: unknown) => void>();
  // 原执行已接续，但插件还没按原号接回。内核只保护可竞争的净增量，不提前获配。
  const reconnecting = new Set<string>();
  const awaitingDelivery = () => reconnecting.size ? [...reconnecting] : undefined;
  const confirming = new Map<string, Invocation>();
  const reviewAfterWait = new Map<string, Ticket>();
  const deadlines = new Map<string, number>();
  let nextDeadline = Infinity;
  const latest = new Map<string, string>();
  const attached = new Map<string, Invocation>();
  const listeners = new Set<(event: Event) => void>();
  const waiting = new Map<string, Set<() => void>>();
  let scheduled = false;

  function available(): Quotas {
    return Object.fromEntries(shared.map(([name, pool]) => [name, remaining(pool)]));
  }

  function initialState(limits: Quotas) {
    const values = readQuotas(limits, "limits", "limits");
    return new State({ limits: Object.fromEntries(Object.entries(values).map(([k, n]) => ["shared:" + k, n])) }, "host");
  }

  function register(key: string, item: Item) {
    items.set(key, item);
    for (const scope of scopes(item.path)) include(owners, scope, key);
  }

  function unregister(key: string) {
    for (const scope of scopes(items.get(key)!.path)) exclude(owners, scope, key);
    items.delete(key);
    latest.delete(key);
  }

  // 宿主只核对登记身份与调用、任务的归属，不再解析调度快照。
  function* registrations() {
    for (const [key, { kind, batchId, id, action }] of items) yield { key, kind, batchId, id, action };
  }

  // 仅登记位置，不求键、不声明占用。两种前置都限制相对次序；是否成功、能否
  // 发起真实调用由宿主按业务项确认，不能从共享调用的内核结算推断。
  function stage(batchId: string, tasks: readonly Task[], { relations }: Schedule) {
    const add: CoreTask[] = tasks.map(() => ({ id: randomUUID(), requires: [unbound] }));
    if (relations) {
      const slots = new Map(tasks.map(({ id }, i) => [id, add[i]]));
      for (const [id, relation] of Object.entries(relations)) {
        slots.get(id)!.observes = Array.from(predecessors(relation), edge => slots.get(edge.id)!.id);
      }
    }
    const commit = state.edit({ add });
    for (const [i, { id, action }] of tasks.entries()) {
      register(add[i].id, { kind: "staged", batchId, id, action, path: [batchId, id] });
    }
    publish(commit);
  }

  function initialKey(batchId: string, id: string) {
    for (const key of targets(batchId, id)) if (items.get(key)!.kind === "staged") return key;
  }

  // 合并到仍在队的共享调用时，同一业务后继可能经多个前置等同一张票。
  // 只为发生合并的后继保留每条边原属的项名，退出某个等待位置时仅撤它的边。
  function redirect(key: string, change: { kind: "discard" } | { kind: "merge"; target: string } | { kind: "detach"; path: string[] }) {
    const replacement = change.kind === "merge" ? change.target : undefined;
    const departing = change.kind === "detach" ? change.path : undefined;
    const update = [];
    const sources = [];
    for (const source of state.query({ observes: key })) {
      const item = items.get(source)!;
      if (item.kind !== "staged" || (departing && item.batchId !== departing[0])) continue;
      const before = state.get(source)!.task.observes;
      const observes: string[] = [];
      const names: string[] | undefined = replacement || item.via ? [] : undefined;
      for (const [i, target] of before.entries()) {
        const name = item.via?.[i] ?? items.get(target)!.id;
        const next = target === key && (!departing || name === departing[1]) ? replacement : target;
        if (!next) continue;
        observes.push(next);
        names?.push(name);
      }
      if (departing && observes.length === before.length) continue;
      update.push({ id: source, observes });
      if (names) sources.push({ item, names });
    }
    if (departing && !update.length) return;
    const commit = state.edit({ update, remove: departing ? [] : [key] });
    for (const { item, names } of sources) item.via = names;
    if (!departing) unregister(key);
    publish(commit);
  }

  function discard(batchId: string, id: string) {
    const key = initialKey(batchId, id);
    if (key) redirect(key, { kind: "discard" });
  }

  // 子批独立记账，但停发仍受组合所在的原位置控制。恢复时运行时按原单重建该关系。
  function linkBatch(batchId: string, parent: string[]) {
    for (let path: string[] | undefined = parent; path; path = parents.get(path[0])) {
      if (path[0] === batchId) throw new Error("组合子批不能循环引用");
    }
    parents.set(batchId, parent.slice(0, 2));
  }

  function paused(path: string[]) {
    for (let at: string[] | undefined = path; at; at = parents.get(at[0])) {
      const group = blocked.get(at[0]);
      if (group && (group.has(undefined) || group.has(at[1]))) return true;
    }
    return false;
  }

  function isBlocked(key: string) {
    const group = waiters.get(key);
    return group ? group.ready === 0 : paused(items.get(key)!.path);
  }

  function demandBlocked(key: string, target: Uses, held?: Uses) {
    return isBlocked(key) || (pausedPools.size > 0 && Object.keys(target).some(name =>
      pausedPools.has(name) && target[name] > (held?.[name] ?? 0)));
  }

  function pauseReason(name: string, amount: number): Shortage {
    const { used, limit } = quotas[name];
    return { ...reason({ name, used, limit, amount }), paused: true };
  }

  function watch({ callId: key, path, signal, root }: CallWaiter) {
    const group: Waiters = waiters.get(key) ?? { total: 0, ready: 0 };
    if (root) {
      const slot = initialKey(path[0], path[1]);
      if (slot && slot !== key) {
        const status = state.get(key)?.status;
        redirect(slot, status && isWaiting(status) ? { kind: "merge", target: key } : { kind: "discard" });
      }
      (group.roots ??= new Set()).add(path);
    }
    const position = { key, path, ready: !paused(path) };
    const targets = scopes(path);
    for (let at = parents.get(path[0]); at; at = parents.get(at[0])) targets.push(...scopes(at));
    const wasBlocked = group.ready === 0;
    group.total++;
    if (position.ready) group.ready++;
    waiters.set(key, group);
    for (const scope of targets) include(watching, scope, position);
    if (group.total > 1 && wasBlocked && group.ready) refresh(key, true);
    // 调额可能已排入一次派发；退出要在同一轮 abort 内生效。
    function leave() {
      if (!exclude(watching, targets[0], position)) return;
      for (let i = 1; i < targets.length; i++) exclude(watching, targets[i], position);
      signal.removeEventListener("abort", leave);
      if (root) {
        group.roots!.delete(path);
        if (signal.aborted && signal.reason !== "shutdown") redirect(key, { kind: "detach", path });
      }
      if (!--group.total) waiters.delete(key);
      else if (position.ready && --group.ready === 0) refresh(key);
    }
    signal.addEventListener("abort", leave, { once: true });
    return leave;
  }

  function refresh(key: string, wasBlocked = false) {
    const entry = state.get(key);
    if (!entry) return;
    const { status, task } = entry;
    if (status === "pending" && demandBlocked(key, task.uses)) publish(state.pause([key]));
    else if (status === "paused" && !demandBlocked(key, task.uses)) publish(state.resume([key]));
    else if (status === "running") {
      refreshUsage(key, task.uses);
      if (wasBlocked && !isBlocked(key)) {
        wake("call:" + key);
        wake();
      }
    }
  }

  function refreshUsage(key: string, held?: Uses) {
    const row = state.pendingUsage(key);
    if (!row || reviewAfterWait.has(row.requestId)) return;
    const blocked = demandBlocked(key, row.uses, held ?? state.get(key)!.task.uses);
    if (row.status === "pending" && blocked) publish(state.pauseUsage(row.requestId));
    if (row.status === "paused" && !blocked && (requests.has(row.requestId) || reconnecting.has(row.requestId))) {
      publish(state.resumeUsage(row.requestId));
    }
  }

  function sharedKey(name: string) {
    if (typeof name !== "string" || !Object.hasOwn(sharedNames, name)) throw new Error("未知额度：" + name);
    return "shared:" + name;
  }

  function policyFor(batchId: string, schedule: unknown): Policy {
    const batch = batches.get(batchId)?.policy;
    if (batch && schedule === batch) return batch;
    const policy = { limits: {}, ...readSchedule(schedule) };
    if (batch && !isDeepStrictEqual(batch, policy)) throw new Error(batchId + "：同批次 schedule 不一致");
    if (batch) return batch;
    Object.freeze(policy.limits);
    for (const uses of Object.values(policy.resources ?? {})) Object.freeze(uses);
    Object.freeze(policy.resources);
    Object.freeze(policy.map);
    return Object.freeze(policy);
  }

  function prepare(batchId: string, schedule: unknown): Batch {
    const policy = policyFor(batchId, schedule);
    return batches.get(batchId) ?? { policy, ...compileResourcePolicy(sharedNames, batchId, policy) };
  }

  function checkCapacity(id: string, action: string, uses: Uses, local: Quotas) {
    for (const [name, n] of Object.entries(uses)) {
      const limit = local[name] ?? quotas[name].limit;
      if (n > limit) {
        const label = name.slice(name.indexOf(":") + 1);
        throw usageError(id + " $" + action + "：初始额度不足，" + label + " 需要 " + n + "，上限 " + limit, "exceeded");
      }
    }
  }

  if (snapshot) {
    const { policies, entries, blocks, staged } = snapshot;
    if (!Array.isArray(policies) || !Array.isArray(entries) || !Array.isArray(blocks) || !Array.isArray(staged)) {
      throw new Error("调度快照缺少批次、调用、待绑定位置或暂停记录");
    }
    if (snapshot.pausedLimits !== undefined) {
      if (!isStringArray(snapshot.pausedLimits)) throw new Error("调度快照暂停额度错误");
      for (const name of snapshot.pausedLimits) pausedPools.add(sharedKey(name));
    }
    for (const row of policies) {
      if (!object(row) || typeof row.batchId !== "string" || batches.has(row.batchId)) throw new Error("调度快照批次错误");
      // 本地调用方也能自定批号；前缀本身不能把普通批次的策略换成外部策略。
      const sharedBatch = row.batchId.startsWith("lease:") ? externalBatch() : undefined;
      const batch = sharedBatch && isDeepStrictEqual(row.policy, sharedBatch.policy)
        ? sharedBatch : prepare(row.batchId, row.policy);
      for (const [name, n] of Object.entries(batch.limits)) {
        if (quotas[name]?.limit !== n) throw new Error("调度快照批次上限不一致");
      }
      batches.set(row.batchId, batch);
    }
    for (const path of blocks) {
      if (!isStringArray(path) || ![1, 2].includes(path.length)) {
        throw new Error("调度快照暂停范围错误");
      }
      include(blocked, path[0], path[1]);
    }
    for (const row of entries) {
      if (!object(row) || typeof row.key !== "string") throw new Error("调度快照调用格式错误");
      const { key, batchId, id, path, action, version } = row;
      const entry = state.get(key);
      if (!entry || items.has(key) || typeof batchId !== "string" || !batches.has(batchId)
        || typeof id !== "string" || typeof action !== "string" || typeof version !== "string"
        || !isStringArray(path) || path[0] !== batchId || path[1] !== id) throw new Error("调度快照调用与内核记录不一致");
      if (row.legacy !== undefined || entry.task.requires.length) throw new Error("调度快照存在无效的调用标记");
      const origin = { batchId, id, path: path.slice(), action, version };
      if (row.external !== undefined || key.startsWith("lease:")) {
        register(key, { kind: "external", ...origin, external: restoreExternal(row, entry) });
      } else register(key, { kind: "call", ...origin });
    }
    for (const row of staged) {
      if (!object(row) || typeof row.key !== "string") throw new Error("调度快照待绑定位置格式错误");
      const { key, batchId, id, action } = row;
      const entry = state.get(key);
      if (!entry || items.has(key) || key.startsWith("lease:")
        || typeof batchId !== "string" || !batches.has(batchId) || typeof id !== "string" || typeof action !== "string"
        || initialKey(batchId, id) || !isWaiting(entry.status)
        || !isDeepStrictEqual(entry.task.requires, [unbound]) || Object.keys(entry.task.uses).length) {
        throw new Error("调度快照待绑定位置与内核记录不一致");
      }
      const { via } = row;
      if (via !== undefined && (!isStringArray(via) || via.length !== entry.task.observes.length ||
        new Set(via).size !== via.length)) throw new Error("调度快照共享前置位置无效");
      register(key, { kind: "staged", batchId, id, action, path: [batchId, id], via: via?.slice() });
    }
    if (items.size !== state.count()) throw new Error("调度快照缺少调用");
    for (const row of state.queuedUsages()) {
      if (items.get(row.id)?.kind === "external") throw new Error("外部额度票据不能变更占用");
      latest.set(row.id, row.requestId);
    }
    if (snapshot.deadlines !== undefined) {
      if (!plainObject(snapshot.deadlines)) throw new Error("调度快照截止时间格式错误");
      for (const [id, time] of Object.entries(snapshot.deadlines)) {
        const request = state.queuedUsage(id);
        if (typeof time !== "number" || !Number.isSafeInteger(time) || time < 0 ||
          !request || !isWaiting(request.status)) throw new Error(id + "：调度快照截止时间无效");
        trackDeadline(id, time);
      }
      expireDue();
    }
  }

  if (pending.size) scheduleDispatch();

  function recover({ callId: key, path, action, version, status, rejectQueued: reject }: RecoveredCall) {
    const item = items.get(key);
    if (item && (action !== item.action || (item.kind !== "staged" && version !== item.version) || !isDeepStrictEqual(path, item.path))) {
      throw new Error(action + "：调用与调度记录不一致");
    }
    const entry = state.get(key);
    switch (status) {
      case "queued":
        // 可能尚未向内核绑定，也可能已经选中但还没进入插件。两者都不能当作可撤销的排队票。
        if (!entry || item?.kind === "staged" || entry.status === "running") return;
        if (!isWaiting(entry.status)) break;
        if (reject) rejectQueued.set(key, reject);
        return;
      case "running": case "unconfirmed":
        if (entry?.status !== "running") break;
        if (status === "unconfirmed") unconfirmed(key);
        return;
      case "done": case "failed": case "cancelled":
        // 结果先落盘、后归还。中断在两者之间时只补原票结算，恢复期间不抢先唤醒。
        if (entry?.status === "running" && entry.run) {
          settle(state.ticket(key, entry.run)!, status === "done", false);
          return;
        }
        if (!entry || entry.status === (status === "done" ? "succeeded" : "failed")
          || (status !== "done" && entry.status === "stopped")) return;
        break;
      default: throw new Error("未知调用状态：" + (status satisfies never));
    }
    throw new Error(action + "：调用状态与原调度票据不一致");
  }

  // 仅补撤尚未重新接入、未曾获配的初次票；运行票和外部票不走这条路径。
  function withdrawInitial(key: string) {
    if (!rejectQueued.has(key) || attached.has(key) || pending.has(key)) return false;
    const entry = state.get(key);
    if (!entry || !isWaiting(entry.status)) return false;
    rejectQueued.delete(key);
    publish(state.stop([key]));
    return true;
  }

  function check(tasks: readonly Task[], registry: Registry, batchId: string, schedule: ResourcePolicy) {
    const batch = prepare(batchId, schedule);
    const fresh = !batches.has(batchId);
    // 同一份声明按检查级别复用；先遇到按需槽位时，根项仍须补查容量。
    const checked = new Map<Quotas, "demand" | "capacity">();
    function visit(action: string, input: Json, id?: string) {
      const binding = registry.get(action);
      if (!binding) throw new Error("$" + action + "：未绑定实例");
      const { uses } = binding;
      // 原批和显式键可能接回在途票或结果；查重后再对真正的新票检查容量。
      if (uses !== undefined) {
        const initial = fresh && id !== undefined && !binding.plugin.key;
        const prior = checked.get(uses);
        if (!prior || (initial && prior === "demand")) {
          const needs = batch.uses(uses);
          if (initial) checkCapacity(id, action, needs, batch.limits);
          checked.set(uses, initial ? "capacity" : "demand");
        }
      }
      for (const call of nested(binding, input).values()) visit(call.action, call.input);
    }
    for (const task of tasks) {
      if ("schedule" in task || "scheduler" in task) throw new Error(task.id + "：项内不支持 schedule 或 scheduler");
      visit(task.action, task.input, task.id);
    }
    if (fresh) {
      batches.set(batchId, batch);
      for (const [name, n] of Object.entries(batch.limits)) publish(state.setLimit(name, n));
    }
  }

  function subscribe(listener: (event: Event) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function canTarget({ batchId, id, status, mode }: QueueTarget) {
    expireDue();
    if (mode === "pause") {
      // 插队会一起阻塞嵌套申请。根票即使未占额度，也不能把持有资源的子调用锁在插队批之后。
      for (const key of affectedCalls(JSON.stringify([batchId, id]))) {
        const entry = state.get(key);
        if (entry?.status === "running" && Object.values(entry.task.uses).some(n => n > 0)) return false;
      }
    }
    for (const key of targets(batchId, id)) {
      const item = items.get(key)!;
      if (item.path.length !== 2) continue;
      if (item.kind === "staged") return status === undefined || status === "queued";
      const entry = state.get(key)!;
      if (entry.status === "running") {
        const request = state.pendingUsage(key);
        if (status !== "running" || !request) return false;
        return mode === "order" || requests.has(request.requestId);
      }
      return status === "queued" && isWaiting(entry.status);
    }
    // 共享调用只有原位置拥有队列身份，不能由另一等待方重复移动。
    return false;
  }

  function admissionQueue() {
    // 宿主先用 inspect() 兑现本轮到期；这里保持纯读，不在同一份视图中再推进修订。
    const { revision, entries } = state.admissionQueue(awaitingDelivery());
    return { revision, entries: entries.map(({ id: key, ...entry }) => {
      const { batchId, id, path } = items.get(key)!;
      return { ...entry, key, batchId, id, path: path.slice() };
    }) };
  }

  function move(revision: number, moves: readonly Move[]) {
    expireDue();
    function reference(ref: QueueReference): QueueRef {
      const { key } = ref;
      const item = items.get(key);
      if (!item || item.kind === "external" || item.path.length !== 2 || item.batchId !== ref.batchId || item.id !== ref.id) {
        throw new Error("队列位置与原调用不一致");
      }
      return ref.kind === "start" ? { id: key, kind: ref.kind }
        : { id: key, kind: ref.kind, run: ref.run, requestId: ref.requestId };
    }
    const move = moves.map(step => ({
      target: reference(step.target), ...("before" in step ? { before: reference(step.before) } : { after: reference(step.after) }),
    }));
    const commit = state.edit({ revision, move });
    if (!commit.delta) throw new Error("移动未改变队列位置");
    publish(commit);
    scheduleDispatch();
    return commit.delta.revision;
  }

  // 保存管理意向或交接已就绪的后继时暂缓驱动，不修改任何候选的暂停或占用。
  function holdDispatch() {
    dispatchHolds++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (!--dispatchHolds) {
        scheduleDispatch();
        wake("dispatch");
      }
    };
  }

  function dispatch() {
    if (!scheduled) return; // 同轮的立即增量可能已先行驱动这次分配。
    scheduled = false;
    if (dispatchHolds) return;
    while (pending.size || requests.size) {
      expireDue();
      const head = state.admit({ preview: true }, awaitingDelivery());
      if (!head) return;
      const { change } = head;
      // 接续中只暂缓交付；预演仍选中却无人接收的才是失联申请，不能替它占票。
      if (change.kind === "granted") {
        const finish = requests.get(change.requestId);
        if (!finish) {
          publish(state.pauseUsage(change.requestId));
          continue;
        }
        const before = state.get(change.id)!.task.uses;
        const allocation = state.apply(head);
        finish();
        publish(allocation, { before });
        continue;
      }
      if (change.kind !== "running") throw new Error("调度预演未返回派发项");
      const selected = pending.get(change.id);
      if (!selected) {
        publish(state.pause([change.id]));
        continue;
      }
      const allocation = state.apply(head);
      const ticket = allocation.result;
      if (!ticket || "requestId" in ticket) throw new Error("调度未返回初次票据");
      pending.delete(ticket.id);
      rejectQueued.delete(ticket.id);
      publish(allocation);
      if (selected === "external" || selected.resident) publish(state.setResident(ticket, true));
      if (selected === "external") lastGrantRevision = state.revision;
      else selected.resolve(ticket);
    }
  }

  function scheduleDispatch() {
    if (!dispatchHolds && !scheduled && (pending.size || requests.size)) {
      scheduled = true;
      queueMicrotask(dispatch);
    }
  }

  function wake(name = "") {
    for (const resume of waiting.get(name) ?? []) resume();
  }

  // 内核决定准入；从已提交的变更提取受影响的池，同时更新共享读数。
  // 结算后任务仍保留末次占用，只有替换用量需要调用方传入提交前的值。
  function changedQuotas(change: Change, before?: Uses) {
    let after: Uses | undefined;
    switch (change.kind) {
      case "limit": {
        if (!change.name.startsWith("shared:")) {
          quotas[change.name] = { limit: change.limit, used: 0 };
          return;
        }
        const pool = quotas[change.name];
        const prior = remaining(pool);
        pool.limit = change.limit;
        return { names: [change.name], sample: remaining(pool) !== prior };
      }
      case "running": after = state.get(change.id)!.task.uses; break;
      case "granted": after = change.uses; break;
      case "succeeded": case "failed": before = state.get(change.id)!.task.uses; break;
      case "usage": after = change.update[0].uses; break; // 每次 setUsage 只替换一张票的占用
      default: return;
    }
    const names: string[] = [];
    let sample = false;
    let released = false;
    function adjust(name: string, diff: number) {
      if (!diff) return;
      if (diff < 0) released = true;
      names.push(name);
      const pool = quotas[name];
      const prior = remaining(pool);
      pool.used += diff;
      if (name.startsWith("shared:") && remaining(pool) !== prior) sample = true;
    }
    // 旧池先处理差额，再补新增池，保持通知顺序而不为每次派发和结算构造并集。
    if (before) for (const name of Object.keys(before)) adjust(name, (after?.[name] ?? 0) - before[name]);
    if (after) {
      for (const name of Object.keys(after)) if (!before?.[name]) adjust(name, after[name]);
    }
    return { names, sample, released };
  }

  function publish<T>({ delta, result }: Commit<T>, options?: { notify?: boolean; before?: Uses }): T {
    if (!delta) return result;
    const { revision, change } = delta;
    const { kind } = change;
    const changed = changedQuotas(change, options?.before);
    // 同步捕获本次提交的余量；异步订阅后再回查会漏掉同一轮内的短暂越界。
    if (changed?.sample && (!needsSample || needsSample())) onAvailable?.(revision, available(), options?.notify ?? true);
    // 提交时固定收件人。微任务按版本顺序通知，重入产生的变更排在当前通知之后。
    if (listeners.size) {
      const recipients = [...listeners];
      queueMicrotask(() => {
        for (const listener of recipients) {
          try {
            Promise.resolve(listener({ revision, kind })).catch(() => {});
          } catch { /* 观察者不参与结算 */ }
        }
      });
    }
    for (const name of changed?.names ?? []) wake(name);
    if (kind === "succeeded" || kind === "failed") wake("call:" + change.id);
    wake();
    if (kind === "pending" || kind === "usageResumed" || kind === "limit" || kind === "succeeded" ||
      kind === "failed" || (kind === "usage" && changed?.released)) scheduleDispatch();
    return result;
  }

  async function acquire(key: string, item: CallItem, value: Quotas, signal: AbortSignal, info?: Invocation): Promise<Ticket> {
    const existing = state.get(key);
    if (existing?.status === "running" && existing.run) {
      const ticket = state.ticket(key, existing.run)!;
      const waiting = state.pendingUsage(key);
      if (waiting) {
        reviewAfterWait.delete(waiting.requestId);
        reconnecting.add(waiting.requestId);
        refreshUsage(key, existing.task.uses);
        scheduleDispatch();
      } else publish(state.setResident(ticket, false));
      return ticket;
    }
    const staged = items.get(key)?.kind === "staged";
    if (!existing || staged) {
      const batch = batches.get(item.batchId)!;
      try {
        const initial = batch.uses(value);
        checkCapacity(item.id, item.action, initial, batch.limits);
        // 宿主已确认全部业务前置，绑定原位置而非重新排尾。
        const added = staged
          ? state.edit({ update: [{ id: key, requires: [], observes: [], uses: initial }] })
          : state.add({ id: key, uses: initial });
        // 已登记位置的原批和原项不变，无需再次建立归属索引。
        if (staged) items.set(key, item);
        else register(key, item);
        publish(added);
      } catch (error) {
        if (staged) discard(item.batchId, item.id);
        info?.rejectQueued?.();
        throw error;
      }
    } else if (!isWaiting(existing.status)) {
      throw new Error(item.action + "：不能重新派发终态调用");
    }
    refresh(key);
    const selected = Promise.withResolvers<Ticket>();
    function stop() {
      if (!pending.delete(key)) return;
      if (!info || signal.reason !== "shutdown") {
        rejectQueued.delete(key);
        publish(state.stop([key]));
      }
      selected.reject(signal.reason);
    }
    if (info?.rejectQueued) rejectQueued.set(key, info.rejectQueued);
    pending.set(key, { ...selected, resident: !info });
    signal.addEventListener("abort", stop, { once: true });
    scheduleDispatch();
    try {
      // 排队时也保存关联；选中后由运行时另存外发意图。
      const [ticket] = await Promise.all([selected.promise, info?.checkpoint?.()]);
      return ticket;
    } finally {
      pending.delete(key);
      signal.removeEventListener("abort", stop);
    }
  }

  // 外部票只用共享池，没有批内额度或映射。保留逐票快照格式，不逐票编译和持有相同的策略。
  function externalBatch() {
    if (leaseBatch) return leaseBatch;
    const policy = Object.freeze({ limits: Object.freeze({}) });
    return leaseBatch = { policy, ...compileResourcePolicy(sharedNames, "lease:", policy) };
  }

  function restoreExternal(row: Record<string, unknown>, { task, status, run }: Entry): External {
    const { id, uses, dependsOn, observes, requires, mutex } = task;
    const pools = Object.keys(uses);
    if (!isExternalTicket(row) || batches.get(id) !== leaseBatch
      || dependsOn.length || observes.length || requires.length || mutex.length || blocked.has(id)
      || !pools.length || pools.some(name => !name.startsWith("shared:"))
      || (row.external.exceeded && status !== "stopped")) {
      throw new Error("外部额度票据无效：" + id);
    }
    switch (status) {
      case "pending": case "paused":
        if ((status === "paused") !== pools.some(name => pausedPools.has(name)) ||
            pools.some(name => uses[name] > quotas[name].limit)) throw new Error("外部额度排队状态与共享池不一致：" + id);
        pending.set(id, "external");
        externalActive++;
        break;
      case "running":
        // 外部执行方没有可等待的完工承诺，恢复后仍须持有原票。
        if (!run || state.setResident(state.ticket(id, run)!, true, { preview: true }) !== null) {
          throw new Error("外部额度缺少常驻占用：" + id);
        }
        externalActive++;
        break;
      case "succeeded": case "stopped": break;
      default: throw new Error("外部额度票据状态无效：" + id);
    }
    return { ...row.external };
  }

  function leaseDemand(uses: unknown) {
    try {
      const entries = Object.entries(readQuotas(uses, "lease.uses", "uses"));
      if (!entries.length) throw new Error("lease.uses 需要非空额度");
      return Object.fromEntries(entries.map(([name, n]) => [sharedKey(name), n]));
    } catch (cause) {
      return leaseError(400, cause instanceof Error ? cause.message : "额度无效");
    }
  }

  // 不在宿主控制队列中等待额度。外部程序通过原编号取结果，断开连接不撤销申请。
  function externalLease(input: Json): LeaseResult {
    const { op, id, owner, uses } = readLease(input);
    const key = "lease:" + id;
    const item = items.get(key);
    const prior = item?.kind === "external" ? item.external : undefined;
    if (prior && prior.owner !== owner) return leaseError(409, "额度编号已绑定其他占用者");
    if (op === "acquire") {
      const demand = leaseDemand(uses);
      if (prior) {
        if (!isDeepStrictEqual(state.get(key)!.task.uses, demand)) return leaseError(409, "同一编号的申请内容不一致");
      } else {
        if (batches.has(key)) return leaseError(409, "外部额度编号与已有批次冲突");
        if (Object.entries(demand).some(([name, n]) => n > quotas[name].limit)) return { id, owner, status: "exceeded" };
        const batch = externalBatch();
        const added = state.add({ id: key, uses: demand });
        batches.set(key, batch);
        register(key, { kind: "external", batchId: key, id, path: [key, id], action: "external-lease", version: "1", external: { owner } });
        externalActive++;
        pending.set(key, "external");
        publish(added);
        refresh(key);
        scheduleDispatch();
        dispatch();
      }
    } else if (!prior) return { id, owner, status: "missing" };
    const { status, run } = state.get(key)!;
    switch (status) {
      case "running":
        if (op !== "release") return { id, owner, status: "granted" };
        publish(state.settle(state.ticket(key, run!)!));
        externalActive--;
        return { id, owner, status: "released" };
      case "pending": case "paused":
        if (op !== "cancel") return { id, owner, status: "queued" };
        pending.delete(key);
        publish(state.stop([key]));
        externalActive--;
        return { id, owner, status: "cancelled" };
      case "succeeded": return { id, owner, status: "released" };
      case "stopped": return { id, owner, status: prior?.exceeded ? "exceeded" : "cancelled" };
      default: throw new Error("外部额度票据状态无效：" + key);
    }
  }

  // 本地实例独占原票。获配后即使 signal 随即中止，也必须由实例方确认实际释放。
  async function hold(name: string, uses: Quotas, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = randomUUID();
    batches.set(id, prepare(id, {}));
    const item: CallItem = { kind: "call", batchId: id, id, path: [id, id], action: name, version: "local" };
    let ticket: Ticket;
    try {
      ticket = await acquire(id, item, uses, signal);
    } catch (error) {
      disposeBatch(id);
      throw error;
    }
    return { id, release() {
      if (publish(state.settle(ticket))) disposeBatch(id);
    } };
  }

  // 待核对不是释放承诺。有挂单时暂停它并保留编号；挂单结束后，原票仍不能算作释放出口。
  function unconfirmed(key: string) {
    const entry = state.get(key);
    if (entry?.status !== "running" || !entry.run) return;
    const ticket = state.ticket(key, entry.run)!;
    const row = state.pendingUsage(key);
    if (!row) publish(state.setResident(ticket, true));
    else {
      reviewAfterWait.set(row.requestId, ticket);
      reconnecting.delete(row.requestId);
      // 动作可能在另一条异步分支出错。断开旧接收方及其事件和计时器，不撤销原申请。
      requests.get(row.requestId)?.(new Error(row.requestId + "：调用已退出，请按原编号接续额度申请"));
      publish(state.pauseUsage(row.requestId));
      scheduleDispatch();
    }
  }

  function retainAfterWait(id: string) {
    const ticket = reviewAfterWait.get(id);
    if (!ticket) return;
    reviewAfterWait.delete(id);
    publish(state.setResident(ticket, true));
  }

  function trackDeadline(id: string, time: number) {
    deadlines.set(id, time);
    nextDeadline = Math.min(nextDeadline, time);
  }

  function timeout(id: string) {
    cancelUsage(id, new DOMException("额度等待超时", "TimeoutError"));
  }

  // 关停后没有活跃计时器。恢复、查询和改变准入前先兑现到期撤销；未到期不扫等待项。
  function expireDue() {
    if (!deadlines.size) return;
    const now = Date.now();
    if (now < nextDeadline) return;
    nextDeadline = Infinity;
    for (const [id, deadline] of deadlines) {
      if (deadline <= now) timeout(id);
      else nextDeadline = Math.min(nextDeadline, deadline);
    }
  }

  function cancelUsage(id: string, cause?: unknown): UsageCancellation {
    const commit = state.cancelUsage(id);
    const row = commit.result;
    if (!row) return "missing";
    if (row.status === "granted" || row.status === "exceeded") return row.status;
    if (row.status !== "cancelled") throw new Error(id + "：撤销结果无效");
    deadlines.delete(id);
    reconnecting.delete(id);
    requests.get(id)?.(usageError(id, "cancelled", cause));
    publish(commit);
    retainAfterWait(id);
    scheduleDispatch();
    return "cancelled";
  }

  function settle(ticket: Ticket, ok: boolean, notify = true) {
    const pending = state.pendingUsage(ticket.id);
    if (pending) cancelUsage(pending.requestId);
    publish(state.settle(ticket, ok), { notify });
  }

  async function requestUsage(ticket: Ticket, target: Quotas, options: UsageOptions, info: Invocation) {
    const { id, signal, timeoutMs } = options;
    if (typeof id !== "string" || !id || id.trim() !== id) throw new Error("申请编号不能为空或带首尾空白");
    if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647)) {
      throw new Error(id + "：timeoutMs 需要 0 到 2147483647 的整数");
    }
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error(id + "：signal 需要 AbortSignal");
    expireDue();
    // 接回的是原申请，不重扣用量，也不重新起算超时。
    let row = state.queuedUsage(id);
    if (row) {
      if (row.id !== ticket.id || row.run !== ticket.run || !isDeepStrictEqual(row.uses, target) || requests.has(id) || confirming.has(id)) {
        throw new Error(id + "：申请编号重复或与原票、原目标不符");
      }
    } else {
      if (signal?.aborted) {
        publish(state.recordCancellation(ticket, target, id));
        latest.set(ticket.id, id);
        await info.checkpoint?.();
        throw usageError(id, "cancelled", signal.reason);
      }
      row = publish(state.queueUsage(ticket, target, id));
      if (row.status === "pending") {
        latest.set(ticket.id, id);
        if (timeoutMs !== undefined) trackDeadline(id, Date.now() + timeoutMs);
      }
    }
    if (row.status === "granted") {
      if (!isDeepStrictEqual(state.get(ticket.id)!.task.uses, target)) throw new Error(id + "：获配后占用已经改变");
      return;
    }
    if (!isWaiting(row.status)) throw usageError(id, row.status);
    const done = Promise.withResolvers<unknown>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function detach() {
      requests.delete(id);
      clearTimeout(timer);
      info.signal.removeEventListener("abort", stop);
      signal?.removeEventListener("abort", withdraw);
    }
    function finish(error?: unknown) {
      if (requests.get(id) !== finish) return;
      detach();
      if (error === undefined) {
        deadlines.delete(id);
        // 获配已记账，但关键保存尚未确认；同票重入不能把内存事实当成已交付回执。
        if (info.checkpoint) confirming.set(id, info);
      }
      done.resolve(error);
    }
    function stop() {
      // 关停仅断开当前接收方；原单、等待次序及绝对截止时间随快照接回。
      if (info.signal.reason === "shutdown") finish(info.signal.reason);
      else cancelUsage(id, info.signal.reason);
    }
    function withdraw() { cancelUsage(id, signal?.reason); }
    reconnecting.delete(id);
    requests.set(id, finish);
    try {
      info.signal.addEventListener("abort", stop, { once: true });
      signal?.addEventListener("abort", withdraw, { once: true });
      const deadline = deadlines.get(id);
      if (signal?.aborted) withdraw();
      else if (deadline !== undefined && deadline <= Date.now()) timeout(id);
      else {
        if (deadline !== undefined) timer = setTimeout(timeout, deadline - Date.now(), id);
        refreshUsage(ticket.id);
        scheduleDispatch();
      }
      // 若这一轮即可获配，只需保存最终事实，不为同一结果重复生成快照。
      if (info.checkpoint) {
        await Promise.resolve();
        if (requests.get(id) === finish) await info.checkpoint();
      }
      // 撤销和获配都要等登记及结果保存确认；撤销不能抢在登记写失败前交付。
      const error = await done.promise;
      if (!info.signal.aborted && info.checkpoint) await info.checkpoint();
      if (error !== undefined) throw error;
      info.signal.throwIfAborted();
    } finally {
      if (requests.get(id) === finish) detach();
      if (confirming.get(id) === info) confirming.delete(id);
    }
  }

  async function execute(info: Invocation, start: (lease: Lease) => Promise<Json>): Promise<Json> {
    const { batchId, id, path, action, signal, callId: key } = info;
    signal.throwIfAborted();
    if (attached.has(key)) throw new Error(action + "：调用已接续");
    const batch = batches.get(batchId);
    if (!batch) throw new Error(batchId + "：批次未登记");
    attached.set(key, info);
    let ticket: Ticket;
    try {
      const item: CallItem = { kind: "call", batchId, id, path: path.slice(), action, version: info.binding.version };
      ticket = await acquire(key, item, info.binding.uses ?? {}, signal, info);
    } catch (error) {
      attached.delete(key);
      throw error;
    }
    const call = "call:" + key;
    // 拒绝时就订阅，避免额度在插件调用 wait 之前归还。再次申请或退出时撤掉未用的订阅。
    function listen(names: string[], pools: string[] = []) {
      const ready = Promise.withResolvers<void>();
      function finish() {
        for (const name of names) exclude(waiting, name, finish);
        ready.resolve();
      }
      for (const name of names) include(waiting, name, finish);
      return { finish, promise: ready.promise, pools };
    }
    // 同步增加和唤醒后重试都要等交接保存、调用和相关池同时放行。
    function waitIfPaused(pools: string[]) {
      const paused = pausedPools.size ? pools.filter(name => pausedPools.has(name)) : [];
      if (!dispatchHolds && !isBlocked(key) && !paused.length) return;
      const names = dispatchHolds ? ["dispatch", call, ...paused] : [call, ...paused];
      return { paused, listener: listen(names, pools) };
    }
    let denied: ReturnType<typeof listen> | undefined;
    function active() {
      signal.throwIfAborted();
      if (attached.get(key) !== info || !state.ticket(key, ticket.run)) throw new Error(action + "：执行已结束");
    }
    const lease: Lease = {
      setUsage(value) {
        active();
        expireDue();
        if (state.pendingUsage(key)) throw new Error(action + "：请先撤销等待中的额度申请");
        const next = batch.uses(value);
        const held = state.get(key)!.task.uses;
        denied?.finish();
        denied = undefined;
        const increased = Object.keys(next).filter(name => next[name] > (held[name] ?? 0));
        const exceeded = increased.some(name => next[name] > quotas[name].limit);
        if (increased.length && !exceeded) {
          const blocked = waitIfPaused(increased);
          if (blocked) {
            denied = blocked.listener;
            const reasons = blocked.paused.map(name => pauseReason(name, next[name] - (held[name] ?? 0)));
            return { ok: false, paused: true, reasons };
          }
          if (scheduled) dispatch();
        }
        const result = publish(state.setUsage(ticket, next), { before: held });
        if (result.ok) return result;
        denied = listen([call, ...result.reasons.map(r => r.name)], increased);
        return { ok: false, ...(exceeded && { exceeded: true }), reasons: result.reasons.map(reason) };
      },
      async requestUsage(value, options) {
        active();
        denied?.finish();
        denied = undefined;
        await requestUsage(ticket, batch.uses(value), options, info);
      },
      cancelUsage(id) {
        active();
        const row = state.queuedUsage(id);
        if (!row || row.id !== ticket.id || row.run !== ticket.run) return "missing";
        return cancelUsage(id);
      },
      async wait() {
        active();
        // 没有先申请时仍等任一变化。额度变化与暂停可能同轮发生，恢复后才能重试。
        let next = denied ?? listen(["", call]);
        denied = undefined;
        for (;;) {
          signal.addEventListener("abort", next.finish, { once: true });
          await next.promise;
          signal.removeEventListener("abort", next.finish);
          active();
          const blocked = waitIfPaused(next.pools);
          if (!blocked) return;
          next = blocked.listener;
        }
      },
    };
    let ok = false;
    try {
      const value = await start(lease);
      ok = true;
      return value;
    } finally {
      denied?.finish();
      attached.delete(key);
      if (info.retain()) {
        const request = reconnecting.size && state.pendingUsage(key);
        if (request) reconnecting.delete(request.requestId);
        wake(call);
      } else {
        const positions = waiters.get(key)?.roots;
        if (positions?.size) {
          for (const [batch, item] of positions) handoff?.(batch, item);
        } else if (path.length === 2) handoff?.(batchId, id);
        settle(ticket, ok);
      }
    }
  }

  function targets(batchId: string, id?: string) {
    const scope = JSON.stringify(id === undefined ? [batchId] : [batchId, id]);
    return owners.get(scope) ?? [];
  }

  function affectedCalls(scope: string) {
    const affected = new Set(owners.get(scope));
    for (const key of affected) {
      if (parents.has(key)) for (const child of targets(key)) affected.add(child);
    }
    for (const { key } of watching.get(scope) ?? []) affected.add(key);
    return affected;
  }

  function control(batchId: string, id: string | undefined, pause: boolean) {
    expireDue();
    const path = id === undefined ? [batchId] : [batchId, id];
    const scope = JSON.stringify(path);
    const group = blocked.get(batchId);
    if (pause === !!group?.has(id)) return;
    const affected = affectedCalls(scope);
    const suspended = !pause && waiting.size ? [...affected].filter(key => waiting.has("call:" + key) && isBlocked(key)) : [];
    if (pause) include(blocked, batchId, id);
    else exclude(blocked, batchId, id);
    for (const position of watching.get(scope) ?? []) {
      const ready = !paused(position.path);
      if (ready === position.ready) continue;
      position.ready = ready;
      waiters.get(position.key)!.ready += ready ? 1 : -1;
    }
    for (const key of suspended) if (!isBlocked(key)) wake("call:" + key);
    const keys: string[] = [];
    for (const key of affected) {
      const entry = state.get(key);
      if (!entry) continue;
      if (entry.status === "running") refreshUsage(key, entry.task.uses);
      else if (entry.status === (pause ? "pending" : "paused") && demandBlocked(key, entry.task.uses) === pause) keys.push(key);
    }
    if (keys.length) publish(pause ? state.pause(keys) : state.resume(keys));
    else wake();
  }

  function pausedLimits() {
    return Array.from(pausedPools, key => key.slice(7));
  }

  function pauseLimit(name: string, pause: boolean) {
    const pool = sharedKey(name);
    expireDue();
    if (pausedPools.has(pool) === pause) return;
    if (pause) pausedPools.add(pool);
    else pausedPools.delete(pool);
    const affected = state.query({ uses: pool, status: pause ? "pending" : "paused" });
    const keys = pause ? affected : affected.filter(key => !demandBlocked(key, state.get(key)!.task.uses));
    if (keys.length) publish(pause ? state.pause(keys) : state.resume(keys));
    for (const key of state.pendingUsageIds(pool)) refreshUsage(key);
    if (!pause) wake(pool);
    wake();
  }

  function setLimit(name: string, limit: number) {
    const pool = sharedKey(name);
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error(name + "：上限需要非负安全整数");
    expireDue();
    const lowered = limit < quotas[pool].limit;
    const commit = state.setLimit(pool, limit);
    if (!lowered) return publish(commit);
    const change = commit.delta?.change;
    const exceeded = change?.kind === "limit" ? change.exceeded ?? [] : [];
    for (const id of exceeded) {
      deadlines.delete(id);
      reconnecting.delete(id);
      requests.get(id)?.(usageError(id, "exceeded"));
    }
    // 只核对这个池已经绑定的待发项。未绑定的位置在实际调用登记时检查容量。
    const keys = [...state.query({ uses: pool, status: "pending" }), ...state.query({ uses: pool, status: "paused" })]
      .filter(key => state.get(key)!.task.uses[pool] > limit);
    const stopped = keys.length && state.stop(keys);
    for (const key of keys) {
      rejectQueued.get(key)?.();
      rejectQueued.delete(key);
      const awaiting = pending.get(key);
      if (awaiting === "external") {
        const item = items.get(key);
        if (item?.kind !== "external") throw new Error("缺少外部额度票据：" + key);
        item.external.exceeded = true;
        externalActive--;
      } else awaiting?.reject(usageError(items.get(key)!.action + " " + name, "exceeded"));
      pending.delete(key);
    }
    publish(commit);
    if (stopped) publish(stopped);
    for (const id of exceeded) retainAfterWait(id);
  }

  function cleanup(batchId: string, id?: string) {
    const keys = [...targets(batchId, id)];
    if (keys.some(key => {
      const { status } = state.get(key)!;
      return attached.has(key) || isWaiting(status) || status === "running";
    })) {
      throw new Error(batchId + "：只能清理终态调度记录");
    }
    const removed = state.cleanup(keys);
    for (const key of removed.result) unregister(key);
    publish(removed);
  }

  function disposeBatch(batchId: string) {
    cleanup(batchId);
    batches.delete(batchId);
    parents.delete(batchId);
    blocked.delete(batchId);
  }

  // 仅在完整诊断时做持有关系消除。单批查询与逐次准入不遍历其他批次的等待组。
  function stalls() {
    if (!state.pendingUsageCount) return;
    return new Map(state.stalledUsages().map(row => [row.requestId, row.reason]));
  }

  function requestView(row: QueuedUsage, stalled?: ReturnType<typeof stalls>) {
    const { requestId, status, uses } = row;
    const deadline = deadlines.get(requestId);
    const reason = stalled?.get(requestId);
    return { requestId, status, uses: { ...uses }, ...(deadline !== undefined && { deadline }), ...(reason && { reason }) };
  }

  const dispatchAPI = { check, execute, recover, watch, policyFor, disposeBatch, linkBatch, unconfirmed,
    initialKey, withdrawInitial } satisfies Dispatch;
  return {
    ...dispatchAPI, subscribe, cleanup, available, hold, pauseLimit, pausedLimits, setLimit,
    stage, discard, admissionQueue, move, canTarget, holdDispatch, registrations,
    hasRegistration: (callId: string) => items.has(callId),
    setHandoff(callback: NonNullable<typeof handoff>) { handoff = callback; },
    externalLease,
    get hasExternalWork() { return externalActive !== 0; },
    get hasUsage() { return shared.some(([, pool]) => pool.used > 0); },
    get lastGrantRevision() { return lastGrantRevision; },
    registeredPolicy: (batchId: string) => batches.get(batchId)?.policy,
    cancelUsage: (id: string) => cancelUsage(id),
    usageRequests() {
      expireDue();
      const stalled = stalls();
      return state.queuedUsages().map(row => {
        const { batchId, id, action } = items.get(row.id)!;
        return { batchId, id, action, ...requestView(row, stalled) };
      });
    },
    get admissionChecks() { return state.admissionChecks; },
    get revision() { return state.revision; },
    snapshot() {
      expireDue();
      const staged = [];
      const entries = [];
      for (const [key, item] of items) {
        const { kind, batchId, id, action, path } = item;
        if (kind === "staged") {
          staged.push({ key, batchId, id, action, ...(item.via && { via: item.via.slice() }) });
        } else {
          entries.push({ key, batchId, id, path: path.slice(), action, version: item.version,
            ...(kind === "external" && { external: { ...item.external } }) });
        }
      }
      return {
        admissionVersion,
        state: state.snapshot(),
        policies: Array.from(batches, ([batchId, { policy }]) => ({ batchId, policy: structuredClone(policy) })),
        deadlines: Object.fromEntries(deadlines),
        pausedLimits: pausedLimits(),
        entries, staged,
        blocks: [...blocked].flatMap(([batch, ids]) => Array.from(ids, id => id === undefined ? [batch] : [batch, id])),
      };
    },
    block(batchId: string, id?: string) { control(batchId, id, true); },
    unblock(batchId: string, id?: string) { control(batchId, id, false); },
    usage(): Quotas {
      return Object.fromEntries(shared.map(([name, pool]) => [name, pool.used]));
    },
    inspect(batchIds?: ReadonlySet<string>) {
      expireDue();
      const stalled = batchIds ? undefined : stalls();
      const entries: Entry[] = [];
      function collect(key: string) {
        if (items.get(key)!.kind !== "staged") entries.push(state.get(key)!);
      }
      if (batchIds) {
        for (const batch of batchIds) for (const key of targets(batch)) collect(key);
      } else {
        for (const key of items.keys()) collect(key);
      }
      // items 按内核登记序展示调用记录；准入顺序只读 admissionQueue。
      return entries.sort((a, b) => a.order - b.order).map(({ task, status }) => {
        const key = task.id;
        const item = items.get(key)!;
        const last = latest.get(key);
        const request = last ? state.queuedUsage(last) : null;
        const waiting = isWaiting(status);
        const target = waiting ? task.uses : request && isWaiting(request.status) ? request.uses : undefined;
        const reasons: Shortage[] = [];
        if (target) for (const [name, n] of Object.entries(target)) {
          const amount = n - (waiting ? 0 : task.uses[name] ?? 0);
          if (amount <= 0) continue;
          const { used, limit } = quotas[name];
          if (pausedPools.has(name)) reasons.push(pauseReason(name, amount));
          else if (amount > limit - used) reasons.push(reason({ name, used, limit, amount }));
        }
        // 内部尚未接回的项逻辑上仍在等候，不是管理员暂停的项。
        const visible = status === "paused" && !pending.has(key) && !demandBlocked(key, task.uses) ? "pending" : status;
        return { batchId: item.batchId, id: item.id, action: item.action, path: item.path.slice(), status: visible, reasons,
          ...(request && { request: requestView(request, stalled) }) };
      });
    },
    pause(batchId: string, id: string) { control(batchId, id, true); },
    resume(batchId: string, id: string) { control(batchId, id, false); },
  };
}
