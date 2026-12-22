import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { rank } from "../vendor/scheduler-core/src/ready.ts";
import { State, type Change, type Commit, type Delta, type Entry, type Ticket, type Uses, type QueuedUsage } from "../vendor/scheduler-core/src/state.ts";
import { nested } from "./bindings.ts";
import { isStringArray, object, plainObject, type Admission, type CallStatus, type Dispatch, type Invocation, type Json, type Lease,
  readQuotas, type Quotas, type Registry, type Schedule, type Task, type UsageCancellation, type UsageOptions } from "./model.ts";
import { compileResourcePolicy, readSchedule } from "./resource-policy.ts";

type Shortage = Extract<Admission, { ok: false }>["reasons"][number];
type Event = { revision: number; kind: Change["kind"] };
type External = { owner: string; exceeded?: true };
type LeaseResult = {
  id: string; owner: string;
  status: "missing" | "queued" | "granted" | "exceeded" | "cancelled" | "released";
};
type Item = Pick<Invocation, "batchId" | "id" | "path" | "action"> & {
  version: string; legacy?: true; external?: External;
};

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

type Policy = Schedule & { priority: number; limits: Quotas };
type Batch = ReturnType<typeof compileResourcePolicy> & { policy: Policy };
type Position = { key: string; path: string[]; ready: boolean };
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
  // 按原批次和顶层项标识，而非登记时间；后续满足依赖的项也能使用同一顺序。
  const preferred = new Map<string, number>();
  const incoming = new Map<string, Uses>();
  let handoff: ((batchId: string, id: string, succeeded: boolean) => void) | undefined;
  const watching = new Map<string, Set<Position>>();
  // 每批单独清理，undefined 代表暂停整个批次，其他成员是单项暂停。
  const blocked = new Map<string, Set<string | undefined>>();
  const parents = new Map<string, string[]>();
  const pausedPools = new Set<string>();
  const waiters = new Map<string, { total: number; ready: number }>();
  const pending = new Map<string, (PromiseWithResolvers<Ticket> & { resident: boolean }) | "external">();
  let externalActive = 0;
  let lastGrantRevision = 0;
  let leaseBatch: Batch | undefined;
  const rejectQueued = new Map<string, () => void>();
  const requests = new Map<string, (error?: unknown) => void>();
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
    if (incoming.size && item.path.length === 2) incoming.delete(JSON.stringify(item.path));
    for (const scope of scopes(item.path)) include(owners, scope, key);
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

  function watch(key: string, path: string[], signal: AbortSignal) {
    const position = { key, path, ready: !paused(path) };
    const targets = scopes(path);
    for (let at = parents.get(path[0]); at; at = parents.get(at[0])) targets.push(...scopes(at));
    const group = waiters.get(key) ?? { total: 0, ready: 0 };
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
    if (row.status === "paused" && !blocked && requests.has(row.requestId)) publish(state.resumeUsage(row.requestId));
  }

  function sharedKey(name: string) {
    if (typeof name !== "string" || !Object.hasOwn(sharedNames, name)) throw new Error("未知额度：" + name);
    return "shared:" + name;
  }

  function policyFor(batchId: string, schedule: unknown): Policy {
    const batch = batches.get(batchId)?.policy;
    if (batch && schedule === batch) return batch;
    const policy = { priority: 0, limits: {}, ...readSchedule(schedule) };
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
    const { policies, entries, blocks } = snapshot;
    if (snapshot.admissionVersion !== undefined && snapshot.admissionVersion !== 1) throw new Error("调度快照准入版本不支持");
    if (!Array.isArray(policies) || !Array.isArray(entries) || !Array.isArray(blocks)) {
      throw new Error("调度快照缺少批次、调用或暂停记录");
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
      const legacy = (snapshot.admissionVersion === undefined || row.legacy === true)
        && (entry.status === "pending" || entry.status === "paused");
      const item: Item = { batchId, id, path: path.slice(), action, version, ...(legacy && { legacy: true }) };
      if (row.external !== undefined || key.startsWith("lease:")) {
        item.external = restoreExternal(row, entry, snapshot.admissionVersion);
      }
      register(key, item);
    }
    if (items.size !== state.count()) throw new Error("调度快照缺少调用");
    for (const row of state.queuedUsages()) {
      if (items.get(row.id)?.external) throw new Error("外部额度票据不能变更占用");
      latest.set(row.id, row.requestId);
    }
    if (snapshot.deadlines !== undefined) {
      if (!plainObject(snapshot.deadlines)) throw new Error("调度快照截止时间格式错误");
      for (const [id, time] of Object.entries(snapshot.deadlines)) {
        const request = state.queuedUsage(id);
        if (typeof time !== "number" || !Number.isSafeInteger(time) || time < 0 ||
          !request || !["pending", "paused"].includes(request.status)) throw new Error(id + "：调度快照截止时间无效");
        trackDeadline(id, time);
      }
      expireDue();
    }
  }

  if (pending.size) scheduleDispatch();

  function recover(key: string, path: string[], action: string, version: string, status: CallStatus, reject?: () => void) {
    const item = items.get(key);
    if (item && (action !== item.action || version !== item.version || !isDeepStrictEqual(path, item.path))) {
      throw new Error(action + "：调用与调度记录不一致");
    }
    const entry = state.get(key);
    if (status === "queued") {
      if (reject && (entry?.status === "pending" || entry?.status === "paused")) rejectQueued.set(key, reject);
      // 可能已被内核选中，但尚未进入插件。也可能尚未向内核登记。
      if (!entry || ["pending", "paused", "running"].includes(entry.status)) return;
    } else if (status === "running" || status === "unconfirmed") {
      if (entry?.status === "running") {
        if (status === "unconfirmed") unconfirmed(key);
        return;
      }
    } else {
      // 结果先落盘、后归还。中断在两者之间时，只补原票的结算。
      if (entry?.status === "running" && entry.run) {
        // 恢复期记录余量变化，宿主完成整批恢复前不抢先唤醒。
        settle(state.ticket(key, entry.run)!, status === "done", false);
        return;
      }
      if (!entry || entry.status === (status === "done" ? "succeeded" : "failed")
        || ((status === "cancelled" || status === "failed") && entry.status === "stopped")) return;
    }
    throw new Error(action + "：调用状态与原调度票据不一致");
  }

  // 仅补撤尚未重新接入、未曾获配的初次票；运行票和外部票不走这条路径。
  function withdrawInitial(key: string) {
    if (!rejectQueued.has(key) || attached.has(key) || pending.has(key)) return false;
    const entry = state.get(key);
    if (entry?.status !== "pending" && entry?.status !== "paused") return false;
    rejectQueued.delete(key);
    publish(state.stop([key]));
    return true;
  }

  function check(tasks: readonly Task[], registry: Registry, batchId: string, schedule: Schedule) {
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

  function canReorder(batchId: string, id: string, status?: CallStatus, mode: "order" | "pause" = "order") {
    expireDue();
    if (mode === "pause") {
      // 插队会一起阻塞嵌套申请。根票即使未占额度，也不能把持有资源的子调用锁在插队批之后。
      for (const key of affectedCalls(JSON.stringify([batchId, id]))) {
        const entry = state.get(key);
        if (entry?.status === "running" && Object.values(entry.task.uses).some(n => n > 0)) return false;
      }
    }
    for (const key of targets(batchId, id)) {
      if (items.get(key)!.path.length !== 2) continue;
      const entry = state.get(key)!;
      if (entry.status === "running") {
        const request = state.pendingUsage(key);
        if (status !== "running" || !request) return false;
        return mode === "order" || requests.has(request.requestId);
      }
      return status === "queued" && (entry.status === "pending" || entry.status === "paused");
    }
    // 等待前置或尚未登记。共享调用只能从持票的原位置调整。
    return status === undefined;
  }

  function setOrder(order: readonly Pick<Item, "batchId" | "id">[], onHandoff?: typeof handoff) {
    preferred.clear();
    for (const { batchId, id } of order) preferred.set(JSON.stringify([batchId, id]), preferred.size);
    handoff = onHandoff;
    scheduleDispatch();
  }

  // 前置刚归还或整批刚恢复时，优先后继可能还在等宿主保存，尚无初次票。
  // 只保留这次交接中能满足的声明需求；实际获配仍须经过内核。
  function reserveStart(batchId: string, id: string, uses: Quotas) {
    const scope = JSON.stringify([batchId, id]);
    if (!preferred.has(scope)) return;
    const demand = batches.get(batchId)!.uses(uses);
    incoming.set(scope, demand);
    return () => {
      if (incoming.get(scope) !== demand) return;
      incoming.delete(scope);
      scheduleDispatch();
    };
  }

  function preference() {
    const reserved = new Map<string, number>();
    function fits(target: Uses, held?: Uses) {
      return Object.entries(target).every(([name, n]) =>
        n - (held?.[name] ?? 0) <= remaining(quotas[name]) - (reserved.get(name) ?? 0));
    }
    function reserve(target: Uses, held?: Uses) {
      for (const [name, n] of Object.entries(target)) {
        const need = n - (held?.[name] ?? 0);
        if (need > 0) reserved.set(name, (reserved.get(name) ?? 0) + need);
      }
    }
    function accepts(key: string) {
      const { task } = state.get(key)!;
      const row = state.pendingUsage(key);
      return row ? fits(row.uses, task.uses) : fits(task.uses);
    }
    for (const scope of preferred.keys()) {
      const start = incoming.get(scope);
      if (start && !Object.keys(start).some(name => pausedPools.has(name)) && fits(start)) reserve(start);
      for (const key of owners.get(scope) ?? []) {
        if (items.get(key)!.path.length !== 2) continue;
        const { status, task } = state.get(key)!;
        const row = state.pendingUsage(key);
        if (!row) {
          if (status === "pending" && pending.has(key) && fits(task.uses)) return (id: string) => id === key;
          continue;
        }
        if (demandBlocked(key, row.uses, task.uses) || !fits(row.uses, task.uses)) continue;
        if (requests.has(row.requestId)) {
          if (row.status === "pending") return (id: string) => id === key;
        } else if (attached.has(key) && !reviewAfterWait.has(row.requestId)) {
          // 原票已接回，插件尚未按原编号接续。只保护净增量，不提前确认获配。
          reserve(row.uses, task.uses);
        }
      }
    }
    return reserved.size ? accepts : undefined;
  }

  // 内核不允许改写运行票的优先级。只在同步选择期间摘下抢先的候选；
  // 不撤销申请、不触碰已暂停项，恢复后才交付获配结果。
  function admit(head: Delta<Ticket | QueuedUsage | null>) {
    const accepts = preferred.size ? preference() : undefined;
    const skipped: string[] = [];
    const usages: string[] = [];
    try {
      while (accepts) {
        const { change } = head;
        if (change.kind !== "running" && change.kind !== "granted") throw new Error("调度预演未返回派发项");
        const waiting = change.kind === "running" ? pending.has(change.id) : requests.has(change.requestId);
        if (waiting && accepts(change.id)) break;
        if (change.kind === "running") {
          state.pause([change.id]);
          skipped.push(change.id);
        } else {
          state.pauseUsage(change.requestId);
          usages.push(change.requestId);
        }
        const next = state.admit({ preview: true });
        if (!next) return;
        head = next;
      }
      const before = head.change.kind === "granted" ? state.get(head.change.id)!.task.uses : undefined;
      return { allocation: state.apply(head), before };
    } finally {
      if (skipped.length) state.resume(skipped);
      for (const id of usages) state.resumeUsage(id);
    }
  }

  function dispatch() {
    if (!scheduled) return; // 同轮的立即增量可能已先行驱动这次分配。
    scheduled = false;
    while (pending.size || requests.size) {
      expireDue();
      const head = state.admit({ preview: true });
      if (!head) return;
      const { change } = head;
      // 暂时摘下未接回的旧项，保留原序；不能让失联的调用替其他人占票。
      if (change.kind === "granted" && !requests.has(change.requestId)) {
        publish(state.pauseUsage(change.requestId));
        continue;
      }
      if (change.kind === "running" && !pending.has(change.id)) {
        publish(state.pause([change.id]));
        continue;
      }
      const admitted = admit(head);
      if (!admitted) return;
      const { allocation, before } = admitted;
      const ticket = allocation.result;
      if (!ticket) throw new Error("调度未返回票据");
      if ("requestId" in ticket) {
        requests.get(ticket.requestId)!();
        publish(allocation, { before });
        continue;
      }
      const selected = pending.get(ticket.id)!;
      pending.delete(ticket.id);
      rejectQueued.delete(ticket.id);
      publish(allocation);
      if (selected === "external" || selected.resident) publish(state.setResident(ticket, true));
      if (selected === "external") lastGrantRevision = state.revision;
      else selected.resolve(ticket);
    }
  }

  function scheduleDispatch() {
    if (!scheduled && (pending.size || requests.size)) {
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

  async function acquire(key: string, item: Item, value: Quotas, signal: AbortSignal, info?: Invocation): Promise<Ticket> {
    const existing = state.get(key);
    if (existing?.status === "running" && existing.run) {
      const ticket = state.ticket(key, existing.run)!;
      const waiting = state.pendingUsage(key);
      if (waiting) reviewAfterWait.delete(waiting.requestId);
      else publish(state.setResident(ticket, false));
      return ticket;
    }
    if (!existing) {
      const batch = batches.get(item.batchId)!;
      try {
        const initial = batch.uses(value);
        checkCapacity(item.id, item.action, initial, batch.limits);
        const added = state.add({ id: key, priority: batch.policy.priority, uses: initial });
        register(key, item);
        publish(added);
      } catch (error) {
        info?.rejectQueued?.();
        throw error;
      }
    } else if (existing.status !== "pending" && existing.status !== "paused") {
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
    const policy = Object.freeze({ priority: 0, limits: Object.freeze({}) });
    return leaseBatch = { policy, ...compileResourcePolicy(sharedNames, "lease:", policy) };
  }

  function restoreExternal(row: Record<string, unknown>, { task, status, run }: Entry, admissionVersion: unknown): External {
    const { id, priority, uses, dependsOn, observes, requires, mutex } = task;
    const pools = Object.keys(uses);
    if (!isExternalTicket(row) || admissionVersion !== 1 || row.legacy !== undefined || batches.get(id) !== leaseBatch
      || priority !== 0 || dependsOn.length || observes.length || requires.length || mutex.length || blocked.has(id)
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
    const prior = items.get(key)?.external;
    if (prior && prior.owner !== owner) return leaseError(409, "额度编号已绑定其他占用者");
    if (op === "acquire") {
      const demand = leaseDemand(uses);
      if (prior) {
        if (!isDeepStrictEqual(state.get(key)!.task.uses, demand)) return leaseError(409, "同一编号的申请内容不一致");
      } else {
        if (batches.has(key)) return leaseError(409, "外部额度编号与已有批次冲突");
        if (Object.entries(demand).some(([name, n]) => n > quotas[name].limit)) return { id, owner, status: "exceeded" };
        const batch = externalBatch();
        const added = state.add({ id: key, priority: batch.policy.priority, uses: demand });
        batches.set(key, batch);
        register(key, { batchId: key, id, path: [key, id], action: "external-lease", version: "1", external: { owner } });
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
    const item = { batchId: id, id, path: [id, id], action: name, version: "local" };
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
      // 动作可能在另一条异步分支出错。断开旧接收方及其事件和计时器，不撤销原申请。
      requests.get(row.requestId)?.(new Error(row.requestId + "：调用已退出，请按原编号接续额度申请"));
      publish(state.pauseUsage(row.requestId));
      if (preferred.size) scheduleDispatch();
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
    requests.get(id)?.(usageError(id, "cancelled", cause));
    publish(commit);
    retainAfterWait(id);
    if (preferred.size) scheduleDispatch();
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
    if (row.status !== "pending" && row.status !== "paused") throw usageError(id, row.status);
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
      const item = { batchId, id, path: path.slice(), action, version: info.binding.version };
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
          const paused = pausedPools.size ? increased.filter(name => pausedPools.has(name)) : [];
          if (isBlocked(key) || paused.length) {
            denied = listen([call, ...paused], increased);
            return { ok: false, paused: true, reasons: paused.map(name => pauseReason(name, next[name] - (held[name] ?? 0))) };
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
          const paused = next.pools.filter(name => pausedPools.has(name));
          if (!isBlocked(key) && !paused.length) return;
          next = listen([call, ...paused], next.pools);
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
      if (info.retain()) wake(call);
      else {
        if (preferred.size && path.length === 2) handoff?.(batchId, id, ok);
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
    if (preferred.size) scheduleDispatch();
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
    if (preferred.size) scheduleDispatch();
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
      requests.get(id)?.(usageError(id, "exceeded"));
    }
    // 只核对这个池的待发项。迁移前已排队的旧单继续等扩容，不因此重发或丢单。
    const keys = [...state.query({ uses: pool, status: "pending" }), ...state.query({ uses: pool, status: "paused" })]
      .filter(key => !items.get(key)!.legacy && state.get(key)!.task.uses[pool] > limit);
    const stopped = keys.length && state.stop(keys);
    for (const key of keys) {
      rejectQueued.get(key)?.();
      rejectQueued.delete(key);
      const awaiting = pending.get(key);
      if (awaiting === "external") {
        items.get(key)!.external!.exceeded = true;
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
    if (keys.some(key => attached.has(key) || ["pending", "paused", "running"].includes(state.get(key)!.status))) {
      throw new Error(batchId + "：只能清理终态调度记录");
    }
    const removed = state.cleanup(keys);
    for (const key of removed.result) {
      for (const scope of scopes(items.get(key)!.path)) exclude(owners, scope, key);
      items.delete(key);
      latest.delete(key);
    }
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

  const dispatchAPI = { check, execute, recover, watch, policyFor, disposeBatch, linkBatch, unconfirmed } satisfies Dispatch;
  return {
    ...dispatchAPI, subscribe, cleanup, available, hold, pauseLimit, pausedLimits, setLimit,
    setOrder, canReorder, reserveStart, withdrawInitial,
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
      return {
        admissionVersion: 1,
        state: state.snapshot(),
        policies: Array.from(batches, ([batchId, { policy }]) => ({ batchId, policy: structuredClone(policy) })),
        deadlines: Object.fromEntries(deadlines),
        pausedLimits: pausedLimits(),
        entries: Array.from(items, ([key, item]) => ({ key, ...structuredClone(item) })),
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
      const entries = [];
      if (batchIds) {
        for (const batch of batchIds) for (const key of targets(batch)) entries.push(state.get(key)!);
      } else {
        for (const key of items.keys()) entries.push(state.get(key)!);
      }
      function precedence({ task }: Entry) {
        const { path } = items.get(task.id)!;
        return path.length === 2 ? preferred.get(JSON.stringify(path)) ?? preferred.size : preferred.size;
      }
      return entries.sort(preferred.size ? (a, b) => precedence(a) - precedence(b) || rank(a, b) : rank).map(({ task, status }) => {
        const key = task.id;
        const item = items.get(key)!;
        const last = latest.get(key);
        const request = last ? state.queuedUsage(last) : null;
        const waiting = status === "pending" || status === "paused";
        const target = waiting ? task.uses : request?.status === "pending" || request?.status === "paused" ? request.uses : undefined;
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
