import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { waiting as isWaiting } from "../vendor/scheduler-core/src/model.ts";
import { State, type Change, type Commit, type Entry, type Ticket, type Uses, type QueuedUsage, type QueueRef,
  type Task as CoreTask } from "../vendor/scheduler-core/src/state.ts";
import { Relations, type RelationObject, type RelationResult, type RelationSnapshot } from "../vendor/scheduler-core/src/relations.ts";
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
  | { kind: "staged" }
  | { kind: "call"; version: string }
  | { kind: "external"; version: string; external: External }
);
type CallItem = Extract<Item, { kind: "call" }>;
export type QueueReference = Pick<Origin, "batchId" | "id"> & { key: string } &
  ({ kind: "start" } | { kind: "usage"; run: string; requestId: string });
type Move = { target: QueueReference } & ({ before: QueueReference } | { after: QueueReference });
const unbound = "awaiting-call";
const admissionVersion = 3;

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
type Pool = { limit: number; used: number };
type Position = Pick<Origin, "batchId" | "id">;
type Control =
  | { batchId: string; id?: string; remove?: boolean }
  | (Position & { source: string; until: readonly Position[] });

function scope(batchId: string, id?: string) {
  return JSON.stringify(id === undefined ? [batchId] : [batchId, id]);
}

function readSavedScope(at: string) {
  let path: unknown;
  try {
    path = JSON.parse(at);
  } catch (cause) {
    throw new Error("调度快照控制位置无效：" + at, { cause });
  }
  if (!isStringArray(path) || (path.length !== 1 && path.length !== 2) || scope(path[0], path[1]) !== at) {
    throw new Error("调度快照控制位置无效：" + at);
  }
  return path;
}

function position(at: string): Position {
  // 只解码 scope 生成、或恢复时已核对的具体项。工作 ID 不参与反解。
  const [batchId, id]: [string, string] = JSON.parse(at);
  return { batchId, id };
}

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
  return [scope(batchId), scope(batchId, id)];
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
  // 归属索引只认原调用。批次、位置与实际工作之间的需求和限制由内核保存。
  const locations = new Map<string, Set<string>>();
  const graph = snapshot ? restoreRelations(snapshot.relations) : new Relations();
  const slots = new Map<string, string>();
  const owners = new Map<string, Set<string>>();
  let handoff: ((batchId: string, id: string) => void) | undefined;
  let dispatchHolds = 0;
  const pausedPools = new Set<string>();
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
  const claimWaiters = new Map<string, Set<() => void>>();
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
    if (item.kind === "staged") slots.set(scope(item.batchId, item.id), key);
    for (const scope of scopes(item.path)) include(owners, scope, key);
  }

  function unregister(key: string) {
    const item = items.get(key)!;
    if (item.kind === "staged") slots.delete(scope(item.batchId, item.id));
    for (const scope of scopes(item.path)) exclude(owners, scope, key);
    items.delete(key);
    latest.delete(key);
  }

  // 宿主只核对登记身份与调用、任务的归属，不再解析调度快照。
  function* registrations() {
    for (const [key, { kind, batchId, id, action }] of items) yield { key, kind, batchId, id, action };
  }

  // 批次是旧整批暂停的来源，不是控制列表。求键前只排位置，位置得到确认后才有真实工作。
  function stage(batchId: string, tasks: readonly Task[], { relations }: Schedule) {
    const batch = scope(batchId);
    const add: CoreTask[] = tasks.map(() => ({ id: randomUUID(), requires: [unbound] }));
    const positions: RelationObject[] = tasks.map(({ id }) => ({ id: scope(batchId, id), onDemand: true }));
    if (relations) {
      const keys = new Map(tasks.map(({ id }, i) => [id, add[i].id]));
      for (const [i, { id }] of tasks.entries()) {
        if (!Object.hasOwn(relations, id)) continue;
        const relation = relations[id], row = positions[i];
        row.dependsOn = relation.dependsOn?.map(name => scope(batchId, name));
        row.observes = relation.observes?.map(name => scope(batchId, name));
        add[i].observes = Array.from(predecessors(relation), edge => keys.get(edge.id)!);
      }
    }
    const staged = state.edit({ add }, { preview: true });
    graph.edit({ add: [{ id: batch }, ...positions], needs: positions.map(({ id }) => ({ from: batch, to: id })) });
    locations.set(batchId, new Set(positions.map(row => row.id)));
    for (const [i, { id, action }] of tasks.entries()) {
      register(add[i].id, { kind: "staged", batchId, id, action, path: [batchId, id] });
    }
    if (staged) publish(state.apply(staged));
  }

  function validatePlan(batchId: string, tasks: readonly Task[], { relations }: Schedule) {
    const batch = scope(batchId);
    if (!graph.has(batch) || locations.get(batchId)?.size !== tasks.length) throw new Error(batchId + "：调度位置与计划不符");
    for (const { id } of tasks) {
      const at = scope(batchId, id);
      if (graph.settled(at) !== undefined) continue;
      const relation = relations && Object.hasOwn(relations, id) ? relations[id] : undefined;
      const remaining = graph.prerequisites(at);
      for (const kind of ["dependsOn", "observes"] as const) {
        const expected = (relation?.[kind] ?? []).map(name => scope(batchId, name)).filter(key => {
          const ok = graph.settled(key);
          if (kind === "dependsOn" && ok === false) throw new Error(at + "：成功前置已失败");
          return ok === undefined;
        });
        if (!isDeepStrictEqual(expected, remaining[kind])) throw new Error(at + "：调度前置与计划不符");
      }
      if (!isDeepStrictEqual(graph.needers(at), [batch])) throw new Error(at + "：调度位置与原批次不符");
    }
  }

  function initialKey(batchId: string, id: string) {
    return slots.get(scope(batchId, id));
  }

  // 业务前置始终引用原位置。只给仍在队的后继交付本次变化的一条排位边；
  // 两个前置共享同一申请时按次数增减，不复制整列，也不用保存第二份边来源表。
  function bindOrder(at: string, prior: string, change: { kind: "merge"; target?: string } | { kind: "detach" }) {
    const replace = change.kind === "merge" ? change.target : undefined;
    const update = [];
    for (const next of graph.successors(at)) {
      const id = slots.get(next);
      if (id) update.push({ id, observes: { remove: [prior], ...(replace && { add: [replace] }) } });
    }
    if (change.kind === "detach" && !update.length) return;
    const commit = state.edit({ update, remove: change.kind === "merge" ? [prior] : [] });
    if (change.kind === "merge") unregister(prior);
    publish(commit);
  }

  // 尚未求键即退出、前置阻断、命中缓存结果：成组撤销未绑定位置及其排位边。
  function discard(keys: string[]) {
    if (!keys.length) return;
    const removed = new Set(keys);
    const links = new Map<string, string[]>();
    for (const key of keys) {
      for (const id of state.query({ observes: key })) {
        if (!removed.has(id) && !links.has(id)) links.set(id, state.get(id)!.task.observes.filter(k => removed.has(k)));
      }
    }
    const update = Array.from(links, ([id, remove]) => ({ id, observes: { remove } }));
    const commit = state.edit({ update, remove: keys });
    for (const key of keys) unregister(key);
    publish(commit);
  }

  // 只投影许可发生变化的工作或尚未绑定的位置。等待来源即使未改变队列也随 graph 保存。
  function projection(changed: readonly string[], preview?: RelationResult) {
    const pause: string[] = [], resume: string[] = [];
    for (const id of changed) {
      const key = slots.get(id) ?? id;
      if (key !== id && graph.has(key)) continue; // 已有真实需求，不能再按首位置覆盖。
      const status = state.get(key)?.status;
      if (!status || (status !== "running" && !isWaiting(status))) continue;
      const blocked = !graph.allowed(id, preview);
      if (state.isPaused(key) !== blocked) (blocked ? pause : resume).push(key);
    }
    // 需求图的派生层号在恢复后可能不同。只固定本次控制增量及唤醒顺序，不改变准入队序。
    return { pause: pause.sort(), resume: resume.sort() };
  }

  function permissions(changed: readonly string[]) {
    const control = projection(changed);
    if (control.pause.length || control.resume.length) publish(state.control(control));
  }

  function outcomes(rows: readonly (Position & { ok: boolean })[]) {
    const settle = rows.map(({ batchId, id, ok }) => ({ id: scope(batchId, id), ok }));
    const { ready, blocked, changed, released } = graph.edit({ settle });
    const remove = [];
    for (const { id } of [...settle, ...blocked]) {
      const key = slots.get(id);
      if (key) remove.push(key);
    }
    discard(remove);
    permissions(changed);
    return {
      ready: ready.map(position),
      blocked: blocked.map(({ id, by }) => ({ ...position(id), by: position(by).id })),
      released: [...new Set(released.filter(row => row.source !== "manual").map(row => row.source.slice(1)))],
    };
  }

  // 本地 run 没有托管 stage，也允许预先暂停未来的批次或位置。
  function ensureScope(batchId: string, id?: string) {
    const batch = scope(batchId);
    const at = scope(batchId, id);
    if (!graph.has(at)) {
      const add: RelationObject[] = graph.has(batch) ? [] : [{ id: batch }];
      if (id !== undefined) add.push({ id: at, onDemand: true });
      graph.edit({ add, needs: id === undefined ? [] : [{ from: batch, to: at }] });
      if (id !== undefined) include(locations, batchId, at);
    }
    return at;
  }

  function watch({ callId: key, parentCallId, path, signal, root }: CallWaiter) {
    const from = parentCallId ?? ensureScope(path[0], path[1]);
    const need = { from, to: key, ...(!root && { source: JSON.stringify(path) }) };
    const slot = root && slots.get(from);
    if (slot && slot !== key) {
      const status = state.get(key)?.status;
      bindOrder(from, slot, { kind: "merge", target: status && isWaiting(status) ? key : undefined });
    }
    const add = graph.has(key) ? [] : [{ id: key, onDemand: true }];
    permissions(graph.edit({ add, needs: [need] }).changed);
    // 退出与 abort 同轮生效；关停只断开交付，保留原需求和队序供接续。
    let left = false;
    function leave() {
      if (left) return;
      left = true;
      signal.removeEventListener("abort", leave);
      if (signal.reason === "shutdown" || !graph.has(key)) return;
      const status = state.get(key)?.status;
      if (status && status !== "running" && !isWaiting(status)) {
        permissions(graph.edit({ remove: [key] }).changed);
      } else if (graph.has(from)) {
        if (root && signal.aborted && status && isWaiting(status)) bindOrder(from, key, { kind: "detach" });
        permissions(graph.edit({ needs: [{ ...need, remove: true }] }).changed);
        if (!status && !graph.needers(key).length) graph.edit({ remove: [key] });
      }
    }
    signal.addEventListener("abort", leave, { once: true });
    return leave;
  }

  function poolBlocked(target: Uses, held?: Uses) {
    return pausedPools.size > 0 && Object.keys(target).some(name =>
      pausedPools.has(name) && target[name] > (held?.[name] ?? 0));
  }

  function pauseReason(name: string, amount: number): Shortage {
    const { used, limit } = quotas[name];
    return { ...reason({ name, used, limit, amount }), paused: true };
  }

  // 临时交付暂停与持续的工作限制独立；接回插件不能清除暂停来源。
  function delivery(key: string) {
    const row = state.pendingUsage(key);
    if (!row || reviewAfterWait.has(row.requestId)) return;
    if (poolBlocked(row.uses, state.get(key)!.task.uses)) publish(state.pauseUsage(row.requestId));
    else if (requests.has(row.requestId) || reconnecting.has(row.requestId)) publish(state.resumeUsage(row.requestId));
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

  function restoreRelations(input: unknown) {
    const restored = Relations.restore(input);
    // 内核已经逐项解析并核对过原快照。这里只校验 JR 分配的身份和来源，不再复制整张图。
    const { add, holds } = input as RelationSnapshot;
    for (const { id, onDemand, dependsOn, observes } of add) {
      if (!id.startsWith("[")) {
        if (!onDemand || dependsOn || observes) throw new Error("调度快照工作必须由位置按需发起：" + id);
        continue;
      }
      const [batchId, itemId] = readSavedScope(id);
      if (itemId === undefined) {
        if (onDemand || dependsOn || observes) throw new Error("调度快照批次应独立发起：" + id);
      } else {
        if (!onDemand || !restored.has(scope(batchId))) throw new Error("调度快照位置缺少原批次：" + id);
        include(locations, batchId, id);
      }
    }
    for (const { id, source, until } of holds) {
      if (id.startsWith("[")) {
        if (source === "manual" && !until) continue;
        if (until && source.startsWith(":") && readSavedScope(id).length === 2) {
          const conditions = locations.get(source.slice(1));
          if (conditions && until.every(at => conditions.has(at))) continue;
        }
      }
      throw new Error("调度快照限制来源或解除条件无效：" + id);
    }
    return restored;
  }

  if (snapshot) {
    const { policies, entries, staged } = snapshot;
    if (!Array.isArray(policies) || !Array.isArray(entries) || !Array.isArray(staged)) {
      throw new Error("调度快照缺少批次、调用或待绑定位置");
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
      if (!graph.has(scope(batchId, id))) throw new Error("调度快照缺少待绑定位置的关系");
      register(key, { kind: "staged", batchId, id, action, path: [batchId, id] });
    }
    for (const [key, item] of items) {
      const id = graph.has(key) ? key : scope(item.batchId, item.id);
      const { status } = state.get(key)!;
      if ((isWaiting(status) || status === "running") && graph.has(id) && state.isPaused(key) === graph.allowed(id)) {
        throw new Error("调度快照工作暂停与需求关系不一致");
      }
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

  // 求键期间也可能已产生子需求。只撤本位置持有的直接边，不取消共享原票或推断停止结果。
  function withdrawDemand(batchId: string, id: string) {
    const at = scope(batchId, id);
    if (!graph.has(at)) return;
    const needs = graph.demands(at).map(row => ({ ...row, remove: true }));
    if (needs.length) permissions(graph.edit({ needs }).changed);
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

  function check(tasks: readonly Task[], registry: Registry, batchId: string, schedule: ResourcePolicy,
    { preview, freshRoots }: { preview?: boolean; freshRoots?: boolean } = {}) {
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
        const initial = fresh && id !== undefined && (freshRoots || !binding.plugin.key);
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
    function accept() {
      if (!fresh || batches.has(batchId)) return;
      batches.set(batchId, batch);
      for (const [name, n] of Object.entries(batch.limits)) publish(state.setLimit(name, n));
    }
    if (!preview) accept();
    return accept;
  }

  function subscribe(listener: (event: Event) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function canPause({ batchId, id, status }: Position & { status: CallStatus | undefined }) {
    expireDue();
    // 插队不能把持有资源的嵌套调用锁在插队项之后；只沿实际需求核对受影响的占用。
    const affected = new Set(graph.needs(scope(batchId, id)));
    for (const key of affected) {
      for (const child of graph.needs(key)) affected.add(child);
      const entry = state.get(key);
      if (entry?.status === "running" && Object.values(entry.task.uses).some(n => n > 0)) return false;
    }
    for (const key of targets(batchId, id)) {
      const item = items.get(key)!;
      if (item.path.length !== 2) continue;
      if (item.kind === "staged") return status === undefined || status === "queued";
      const entry = state.get(key)!;
      if (entry.status === "running") {
        const request = state.pendingUsage(key);
        if (status !== "running" || !request) return false;
        return requests.has(request.requestId);
      }
      return status === "queued" && isWaiting(entry.status);
    }
    // 没有独立申请的共享等待者不能作为插队目标。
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

  function move(revision: number, moves: readonly Move[], controls?: readonly Control[]) {
    expireDue();
    function reference(ref: QueueReference): QueueRef {
      const { key } = ref;
      const item = items.get(key);
      if (!item || item.kind === "external" || item.path.length !== 2 || item.batchId !== ref.batchId || item.id !== ref.id
        || !graph.has(scope(item.batchId, item.id))) {
        throw new Error("队列位置与原调用不一致");
      }
      return ref.kind === "start" ? { id: key, kind: ref.kind }
        : { id: key, kind: ref.kind, run: ref.run, requestId: ref.requestId };
    }
    const move = moves.map(step => ({
      target: reference(step.target), ...("before" in step ? { before: reference(step.before) } : { after: reference(step.after) }),
    }));
    // 同一修订校验排位与持续限制。移动无效时，两边都不能留下本次操作的事实。
    const preview = controls && graph.preview(constraints(controls));
    const edit = state.edit({ revision, move, ...(preview && { control: projection(preview.changed, preview) }) }, { preview: true });
    if (edit?.change.kind !== "graph" || !edit.change.move.length) throw new Error("移动未改变队列位置");
    if (preview) graph.apply(preview);
    publish(state.apply(edit));
    scheduleDispatch();
    return edit.revision;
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

  // 初次申请保护全部需求，调额只保护净增量。通知提示重新尝试，并不代表已经获配。
  function wakeClaimWaiters(target: Uses, held?: Uses) {
    for (const name of Object.keys(target)) {
      if (target[name] <= (held?.[name] ?? 0)) continue;
      for (const resume of claimWaiters.get(name) ?? []) resume();
      if (!claimWaiters.size) break;
    }
  }

  function wakeAfterWithdrawal(change: Change) {
    if (!claimWaiters.size) return;
    // 已撤销或超限的申请不在未决列表中，按原申请号读取目标。
    if (change.kind === "cancelled" || change.kind === "usagePaused" || change.kind === "limit") {
      const ids = change.kind === "limit" ? change.exceeded ?? [] : [change.requestId];
      for (const id of ids) {
        const row = state.queuedUsage(id)!;
        wakeClaimWaiters(row.uses, state.get(row.id)!.task.uses);
        if (!claimWaiters.size) break;
      }
    } else if (change.kind === "paused" || change.kind === "stopped" || change.kind === "graph") {
      const keys = change.kind === "graph" ? change.control?.pause ?? [] : change.ids;
      for (const key of keys) {
        const { task, status } = state.get(key)!;
        if (status === "running") {
          const row = state.pendingUsage(key);
          if (row) wakeClaimWaiters(row.uses, task.uses);
        } else wakeClaimWaiters(task.uses);
        if (!claimWaiters.size) break;
      }
    }
  }

  // 组合申请从余量足够变为不足时，也会让出它在其他池保护的份额。
  // 本池变化已由 wake 通知；仅有跨池监听时才查竞争申请。
  function wakeAfterBalanceDrop(name: string, prior: number, balance: number) {
    if (balance >= prior || !claimWaiters.size || (claimWaiters.size === 1 && claimWaiters.has(name))) return;
    for (const key of state.pendingUsageIds(name)) {
      const row = state.pendingUsage(key)!;
      if (row.status === "paused") continue;
      const held = state.get(key)!.task.uses;
      const increase = row.uses[name] - (held[name] ?? 0);
      if (balance < increase && increase <= prior) wakeClaimWaiters(row.uses, held);
      if (!claimWaiters.size) return;
    }
    for (const key of state.query({ uses: name, status: "pending" })) {
      const { uses } = state.get(key)!.task;
      if (balance < uses[name] && uses[name] <= prior) wakeClaimWaiters(uses);
      if (!claimWaiters.size) return;
    }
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
        const balance = remaining(pool);
        wakeAfterBalanceDrop(change.name, prior, balance);
        return { names: [change.name], sample: balance !== prior };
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
      const balance = remaining(pool);
      // 立即调整只拿队列保护后的余额，不会挤掉其他申请。
      if (change.kind === "running" || change.kind === "granted") wakeAfterBalanceDrop(name, prior, balance);
      if (name.startsWith("shared:") && balance !== prior) sample = true;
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
    wakeAfterWithdrawal(change);
    if (kind === "succeeded" || kind === "failed") wake("call:" + change.id);
    if (kind === "graph" && change.control?.resume.length) {
      for (const id of change.control.resume) wake("call:" + id);
      scheduleDispatch();
    }
    // 暂停待接回的申请也会腾出补位机会，但它还没有占用可归还。
    if (reconnecting.size && (kind === "usagePaused" || (kind === "graph" && change.control?.pause.length))) {
      scheduleDispatch();
    }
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
        delivery(key);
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
          : state.edit({ add: [{ id: key, uses: initial }],
            ...(graph.has(key) && !graph.allowed(key) && { control: { pause: [key] } }) });
        if (staged) {
          slots.delete(scope(item.batchId, item.id));
          items.set(key, item);
        } else register(key, item);
        publish(added);
      } catch (error) {
        if (staged) discard([key]);
        info?.rejectQueued?.();
        throw error;
      }
    } else if (!isWaiting(existing.status)) {
      throw new Error(item.action + "：不能重新派发终态调用");
    }
    if (poolBlocked(state.get(key)!.task.uses)) publish(state.pause([key]));
    else if (existing?.status === "paused") publish(state.resume([key]));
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
      || dependsOn.length || observes.length || requires.length || mutex.length || graph.has(scope(id))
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
        if (poolBlocked(demand)) publish(state.pause([key]));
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
      if (isWaiting(row.status)) {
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
        delivery(ticket.id);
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
    function listen({ events, increases = [], watchClaims = false }: {
      events: string[]; increases?: string[]; watchClaims?: boolean;
    }) {
      const ready = Promise.withResolvers<void>();
      function finish() {
        exclude(waiting, call, finish);
        for (const name of events) {
          exclude(waiting, name, finish);
          if (watchClaims) exclude(claimWaiters, name, finish);
        }
        ready.resolve();
      }
      include(waiting, call, finish);
      for (const name of events) {
        include(waiting, name, finish);
        if (watchClaims) include(claimWaiters, name, finish);
      }
      return { finish, promise: ready.promise, increases };
    }
    // 同步增加和唤醒后重试都要等交接保存、调用和相关池同时放行。
    function deliveryWait(pools: string[], retry = false) {
      const paused = pausedPools.size ? pools.filter(name => pausedPools.has(name)) : [];
      if (!dispatchHolds && !paused.length && (!retry || !state.isPaused(key))) return;
      const events = dispatchHolds ? ["dispatch", ...paused] : paused;
      return { paused, listener: listen({ events, increases: pools }) };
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
          const blocked = deliveryWait(increased);
          if (blocked) {
            denied = blocked.listener;
            const reasons = blocked.paused.map(name => pauseReason(name, next[name] - (held[name] ?? 0)));
            return { ok: false, paused: true, reasons };
          }
          if (scheduled) dispatch();
        }
        const result = publish(state.setUsage(ticket, next), { before: held });
        if (result.ok) return result;
        // 仅因队列保护而被拒时，撤销、暂停或另一池变化都能解除保护，本池用量可能不变。
        denied = listen({
          events: result.reasons.map(r => r.name),
          increases: increased,
          watchClaims: result.reasons.every(r => r.queued),
        });
        return { ok: false, ...(exceeded ? { exceeded: true } : result.paused && { paused: true }), reasons: result.reasons.map(reason) };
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
        let next = denied ?? listen({ events: [""] });
        denied = undefined;
        for (;;) {
          signal.addEventListener("abort", next.finish, { once: true });
          await next.promise;
          signal.removeEventListener("abort", next.finish);
          active();
          const blocked = deliveryWait(next.increases, true);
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
        if (handoff && graph.has(key)) {
          for (const at of graph.needers(key)) {
            if (!at.startsWith("[") || slots.has(at)) continue; // 只交接根位置，跳过求键中的子调用。
            const owner = position(at);
            handoff(owner.batchId, owner.id);
          }
        }
        settle(ticket, ok);
      }
    }
  }

  function targets(batchId: string, id?: string) {
    return owners.get(scope(batchId, id)) ?? [];
  }

  function constraints(rows: readonly Control[]) {
    return { holds: rows.map(row => {
      const id = scope(row.batchId, row.id);
      if ("source" in row) return { id, source: ":" + row.source, until: row.until.map(ref => scope(ref.batchId, ref.id)) };
      return { id, source: "manual", remove: row.remove };
    }) };
  }

  function control(rows: readonly Control[], { revision }: { revision?: number } = {}) {
    expireDue();
    if (revision !== undefined && revision !== state.revision) throw new Error("队列修订已变化，请重新 inspect");
    permissions(graph.edit(constraints(rows)).changed);
  }

  function manual(batchId: string, id: string | undefined, remove: boolean) {
    if (remove && !graph.has(scope(batchId, id))) return;
    if (!remove) ensureScope(batchId, id);
    control([{ batchId, id, remove }]);
  }

  function holds(batchId: string, id: string) {
    return graph.holding(scope(batchId, id)).flatMap(({ source, until }) =>
      until ? [{ source: source.slice(1), until: until.map(position) }] : []);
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
    const paused = state.query({ uses: pool, status: "paused" });
    const keys = pause ? [...paused, ...state.query({ uses: pool, status: "pending" })]
      : paused.filter(key => !poolBlocked(state.get(key)!.task.uses));
    if (keys.length) publish(pause ? state.pause(keys) : state.resume(keys));
    for (const key of state.pendingUsageIds(pool)) delivery(key);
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
    const work = removed.result.filter(key => graph.has(key));
    if (work.length) permissions(graph.edit({ remove: work }).changed);
    for (const key of removed.result) unregister(key);
    publish(removed);
  }

  function disposeBatch(batchId: string) {
    cleanup(batchId);
    batches.delete(batchId);
    const batch = scope(batchId);
    if (graph.has(batch)) {
      permissions(graph.edit({ remove: [batch, ...locations.get(batchId) ?? []] }).changed);
      locations.delete(batchId);
    }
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

  const dispatchAPI = { check, execute, recover, watch, policyFor, disposeBatch, unconfirmed,
    initialKey, withdrawDemand, withdrawInitial } satisfies Dispatch;
  return {
    ...dispatchAPI, subscribe, cleanup, available, hold, pauseLimit, pausedLimits, setLimit,
    stage, validatePlan, outcomes, control, holds, admissionQueue, move, canPause, holdDispatch, registrations,
    holdSources: (batchId: string, id: string) => graph.holding(scope(batchId, id))
      .flatMap(({ source, until }) => until ? [source.slice(1)] : []),
    isPaused: (batchId: string, id?: string) => graph.held(scope(batchId, id), "manual"),
    isReady: (batchId: string, id: string) => !graph.waiting(scope(batchId, id)),
    settled: (batchId: string, id: string) => graph.settled(scope(batchId, id)),
    hasSuccessors: (batchId: string, id: string) => graph.hasSuccessors(scope(batchId, id)),
    get hasBlocks() { return graph.hasHolds; },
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
          staged.push({ key, batchId, id, action });
        } else {
          entries.push({ key, batchId, id, path: path.slice(), action, version: item.version,
            ...(kind === "external" && { external: { ...item.external } }) });
        }
      }
      return {
        admissionVersion,
        state: state.snapshot(),
        relations: graph.snapshot(),
        policies: Array.from(batches, ([batchId, { policy }]) => ({ batchId, policy: structuredClone(policy) })),
        deadlines: Object.fromEntries(deadlines),
        pausedLimits: pausedLimits(),
        entries, staged,
      };
    },
    block(batchId: string, id?: string) { manual(batchId, id, false); },
    unblock(batchId: string, id?: string) { manual(batchId, id, true); },
    usage(): Quotas {
      return Object.fromEntries(shared.map(([name, pool]) => [name, pool.used]));
    },
    inspect(batchIds?: ReadonlySet<string>, positions?: readonly Position[]) {
      expireDue();
      const stalled = batchIds || positions ? undefined : stalls();
      const entries: Entry[] = [];
      function collect(key: string) {
        if (items.get(key)!.kind !== "staged") entries.push(state.get(key)!);
      }
      if (positions) {
        for (const { batchId, id } of positions) for (const key of targets(batchId, id)) collect(key);
      } else if (batchIds) {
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
        const visible = status === "paused" && !pending.has(key) && !state.isPaused(key) && !poolBlocked(task.uses) ? "pending" : status;
        return { batchId: item.batchId, id: item.id, action: item.action, path: item.path.slice(), status: visible, reasons,
          ...(request && { request: requestView(request, stalled) }) };
      });
    },
    pause(batchId: string, id: string) { manual(batchId, id, false); },
    resume(batchId: string, id: string) { manual(batchId, id, true); },
  };
}
