import { isDeepStrictEqual } from "node:util";
import { rank } from "../vendor/scheduler-core/src/ready.ts";
import { State, type Change, type Commit, type Ticket, type Uses } from "../vendor/scheduler-core/src/state.ts";
import { nested } from "./bindings.ts";
import { isStringArray, object, plainObject, type Admission, type CallStatus, type Dispatch, type Invocation, type Json, type Lease,
  readQuotas, type Quotas, type Registry, type Schedule, type Task } from "./model.ts";

type Shortage = Extract<Admission, { ok: false }>["reasons"][number];
type Event = { revision: number; kind: Change["kind"] };
type Item = Pick<Invocation, "batchId" | "id" | "path" | "action"> & { version: string };
type Position = { key: string; id: string };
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

export function createScheduler(
  limits: Quotas, snapshot?: unknown, onAvailable?: (revision: number, available: Quotas, notify: boolean) => void,
  needsSample?: () => boolean,
) {
  if (snapshot !== undefined && !object(snapshot)) throw new Error("调度快照需要对象");
  const state = snapshot === undefined ? initialState(limits) : State.restore(snapshot.state);
  const { quotas } = state.usage();
  const shared = new Map<string, Pool>();
  for (const [name, pool] of Object.entries(quotas)) {
    if (name.startsWith("shared:")) shared.set(name, pool);
  }
  const batches = new Map<string, Required<Schedule>>();
  const items = new Map<string, Item>();
  // 清理和查询只认原调用；暂停和恢复还要考虑其他批次的当前等待位置。
  const owners = new Map<string, Set<string>>();
  const watching = new Map<string, Set<Position>>();
  // 每批单独清理，undefined 代表暂停整个批次，其他成员是单项暂停。
  const blocked = new Map<string, Set<string | undefined>>();
  const waiters = new Map<string, { total: number; ready: number }>();
  const pending = new Map<string, (ticket: Ticket) => void>();
  const attached = new Set<string>();
  const listeners = new Set<(event: Event) => void>();
  const waiting = new Map<string, Set<() => void>>();
  let scheduled = false;

  function available(): Quotas {
    return Object.fromEntries(Array.from(shared, ([name, pool]) => [name.slice(7), remaining(pool)]));
  }

  function initialState(limits: Quotas) {
    const values = readQuotas(limits, "limits", "limits");
    return new State({ limits: Object.fromEntries(Object.entries(values).map(([k, n]) => ["shared:" + k, n])) });
  }

  // 从批次身份派生独立前缀，清理后不能把另一批仍在使用的额度分给新批次。
  function prefix(batchId: string) {
    return "batch-" + Buffer.from(JSON.stringify(batchId)).toString("base64url") + ":";
  }

  function register(key: string, item: Item) {
    items.set(key, item);
    for (const scope of scopes(item.path)) include(owners, scope, key);
  }

  function paused([batchId, id]: string[]) {
    const group = blocked.get(batchId);
    return !!group && (group.has(undefined) || group.has(id));
  }

  function isBlocked(key: string) {
    const group = waiters.get(key);
    return group ? group.ready === 0 : paused(items.get(key)!.path);
  }

  function watch(key: string, path: string[], signal: AbortSignal) {
    const position = { key, id: path[1] };
    const targets = scopes(path);
    const group = waiters.get(key) ?? { total: 0, ready: 0 };
    const wasBlocked = group.ready === 0;
    group.total++;
    if (!paused(path)) group.ready++;
    waiters.set(key, group);
    for (const scope of targets) include(watching, scope, position);
    if (group.total > 1 && wasBlocked && group.ready) refresh(key, true);
    // 调额可能已排入一次派发；退出要在同一轮 abort 内生效。
    function leave() {
      if (!exclude(watching, targets[0], position)) return;
      exclude(watching, targets[1], position);
      signal.removeEventListener("abort", leave);
      if (!--group.total) waiters.delete(key);
      else if (!paused(path) && --group.ready === 0) refresh(key);
    }
    signal.addEventListener("abort", leave, { once: true });
    return leave;
  }

  function refresh(key: string, wasBlocked = false) {
    const status = state.get(key)?.status;
    if (status === "pending" && isBlocked(key)) publish(state.pause([key]));
    else if (status === "paused" && !isBlocked(key)) publish(state.resume([key]));
    else if (status === "running" && wasBlocked && !isBlocked(key)) {
      wake("call:" + key);
      wake();
    }
  }

  function known(name: string) {
    if (!shared.has("shared:" + name)) throw new Error("未知额度：" + name);
  }

  function demand(action: string, uses: Quotas) {
    const pairs = Object.entries(readQuotas(uses, "$" + action + ".uses", "uses"));
    for (const [name] of pairs) known(name);
    return pairs;
  }

  function policyFor(batchId: string, schedule: unknown) {
    const batch = batches.get(batchId);
    if (batch && schedule === batch) return batch;
    if (!plainObject(schedule) || Object.keys(schedule).some(k => k !== "limits" && k !== "priority")) {
      throw new Error("schedule 只接受 limits 和 priority");
    }
    const { priority = 0, limits = {} } = schedule;
    if (typeof priority !== "number" || !Number.isSafeInteger(priority)) throw new Error("schedule.priority 需要安全整数");
    const policy = { priority, limits: readQuotas(limits, "schedule.limits", "limits") };
    for (const name of Object.keys(policy.limits)) known(name);
    if (batch && !isDeepStrictEqual(batch, policy)) throw new Error(batchId + "：同批次 schedule 不一致");
    if (batch) return batch;
    Object.freeze(policy.limits);
    return Object.freeze(policy);
  }

  if (snapshot) {
    const { policies, entries, blocks } = snapshot;
    if (!Array.isArray(policies) || !Array.isArray(entries) || !Array.isArray(blocks)) {
      throw new Error("调度快照缺少批次、调用或暂停记录");
    }
    for (const row of policies) {
      if (!object(row) || typeof row.batchId !== "string" || batches.has(row.batchId)) throw new Error("调度快照批次错误");
      const policy = policyFor(row.batchId, row.policy);
      for (const [name, n] of Object.entries(policy.limits)) {
        if (quotas[prefix(row.batchId) + name]?.limit !== n) throw new Error("调度快照批次上限不一致");
      }
      batches.set(row.batchId, policy);
    }
    for (const path of blocks) {
      if (!isStringArray(path) || ![1, 2].includes(path.length)) {
        throw new Error("调度快照暂停范围错误");
      }
      include(blocked, path[0], path[1]);
    }
    for (const row of entries) {
      if (!object(row)) throw new Error("调度快照调用格式错误");
      const { key, batchId, id, path, action, version } = row;
      if (typeof key !== "string" || items.has(key) || typeof batchId !== "string" || !batches.has(batchId)
        || typeof id !== "string" || typeof action !== "string" || typeof version !== "string"
        || !isStringArray(path) || path[0] !== batchId || path[1] !== id
        || !state.get(key)) throw new Error("调度快照调用与内核记录不一致");
      register(key, { batchId, id, path: path.slice(), action, version });
    }
    if (items.size !== state.count()) throw new Error("调度快照缺少调用");
  }

  function recover(key: string, path: string[], action: string, version: string, status: CallStatus) {
    const item = items.get(key);
    if (item && (action !== item.action || version !== item.version || !isDeepStrictEqual(path, item.path))) {
      throw new Error(action + "：调用与调度记录不一致");
    }
    const entry = state.get(key);
    if (status === "queued") {
      // 可能已被内核选中，但尚未进入插件。也可能尚未向内核登记。
      if (!entry || ["pending", "paused", "running"].includes(entry.status)) return;
    } else if (status === "running" || status === "unconfirmed") {
      if (entry?.status === "running") return;
    } else {
      // 结果先落盘、后归还。中断在两者之间时，只补原票的结算。
      if (entry?.status === "running" && entry.run) {
        // 恢复期记录余量变化，宿主完成整批恢复前不抢先唤醒。
        publish(state.settle(state.ticket(key, entry.run)!, status === "done"), { notify: false });
        return;
      }
      if (!entry || entry.status === (status === "done" ? "succeeded" : "failed")
        || (status === "cancelled" && entry.status === "stopped")) return;
    }
    throw new Error(action + "：调用状态与原调度票据不一致");
  }

  function check(tasks: readonly Task[], registry: Registry, batchId: string, schedule: Schedule) {
    const batch = policyFor(batchId, schedule);
    function visit(action: string, input: Json) {
      const binding = registry.get(action);
      if (!binding) throw new Error("$" + action + "：未绑定实例");
      if (binding.uses !== undefined) demand(action, binding.uses);
      for (const call of nested(binding, input).values()) visit(call.action, call.input);
    }
    for (const task of tasks) {
      if ("schedule" in task || "scheduler" in task) throw new Error(task.id + "：项内不支持 schedule 或 scheduler");
      visit(task.action, task.input);
    }
    if (!batches.has(batchId)) {
      batches.set(batchId, batch);
      for (const [name, n] of Object.entries(batch.limits)) publish(state.setLimit(prefix(batchId) + name, n));
    }
  }

  function subscribe(listener: (event: Event) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function dispatch() {
    scheduled = false;
    while (pending.size) {
      const head = state.select(undefined, { preview: true });
      if (!head) return;
      if (head.change.kind !== "running") throw new Error("调度预演未返回派发项");
      // 暂时从就绪队列摘下未接回的旧项，保留优先级和原序。接回时由 acquire 重新核对暂停范围。
      const resolve = pending.get(head.change.id);
      if (!resolve) {
        state.pause([head.change.id]);
        continue;
      }
      const selected = state.apply(head);
      const ticket = selected.result;
      if (!ticket) return;
      pending.delete(ticket.id);
      publish(selected);
      resolve(ticket);
    }
  }

  function scheduleDispatch() {
    if (!scheduled && pending.size) {
      scheduled = true;
      queueMicrotask(dispatch);
    }
  }

  function wake(name = "") {
    for (const resume of waiting.get(name) ?? []) resume();
  }

  // 内核决定准入；从已提交的变更提取受影响的池，同时更新共享读数。
  // 结算后任务仍保留末次占用，只有替换用量需要调用方传入提交前的值。
  function changedQuotas(change: Change, before: Uses = {}) {
    if (!shared.size) return;
    let after: Uses = {};
    switch (change.kind) {
      case "limit": {
        const pool = shared.get(change.name);
        if (!pool) return;
        const prior = remaining(pool);
        pool.limit = change.limit;
        return { names: [change.name], sample: remaining(pool) !== prior };
      }
      case "running": after = state.get(change.id)!.task.uses; break;
      case "succeeded": case "failed": before = state.get(change.id)!.task.uses; break;
      case "usage": after = change.update[0].uses; break; // 每次 setUsage 只替换一张票的占用
      default: return;
    }
    const names: string[] = [];
    let sample = false;
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const diff = (after[name] ?? 0) - (before[name] ?? 0);
      if (!diff) continue;
      names.push(name);
      const pool = shared.get(name);
      if (!pool) continue;
      const prior = remaining(pool);
      pool.used += diff;
      if (remaining(pool) !== prior) sample = true;
    }
    return { names, sample };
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
    if (kind !== "running") scheduleDispatch();
    return result;
  }

  async function execute(info: Invocation, start: (lease: Lease) => Promise<Json>): Promise<Json> {
    const { batchId, id, path, action, signal, callId: key } = info;
    signal.throwIfAborted();
    if (attached.has(key)) throw new Error(action + "：调用已接续");
    const policy = batches.get(batchId);
    if (!policy) throw new Error(batchId + "：批次未登记");
    const { limits: batchLimits, priority } = policy;
    function uses(value: Quotas): Quotas {
      const result: Quotas = {};
      for (const [name, n] of demand(action, value)) {
        result["shared:" + name] = n;
        if (Object.hasOwn(batchLimits, name)) result[prefix(batchId) + name] = n;
      }
      return result;
    }

    async function acquire(): Promise<Ticket> {
      const existing = state.get(key);
      if (existing?.status === "running" && existing.run) return state.ticket(key, existing.run)!;
      if (!existing) {
        const initial = uses(info.binding.uses ?? {});
        const added = state.add({ id: key, priority, uses: initial });
        register(key, { batchId, id, path: path.slice(), action, version: info.binding.version });
        publish(added);
      } else if (existing.status !== "pending" && existing.status !== "paused") {
        throw new Error(action + "：不能重新派发终态调用");
      }
      // 接回旧票时，原位置可能已退出，按本次实际接续者重新判断。
      refresh(key);
      const selected = Promise.withResolvers<Ticket>();
      function stop() {
        if (!pending.delete(key)) return;
        if (signal.reason !== "shutdown") publish(state.stop([key]));
        selected.reject(signal.reason);
      }
      pending.set(key, selected.resolve);
      signal.addEventListener("abort", stop, { once: true });
      scheduleDispatch();
      try {
        // 排队时也保存关联；选中后由运行时另存外发意图。
        const [ticket] = await Promise.all([selected.promise, info.checkpoint?.()]);
        return ticket;
      } finally {
        pending.delete(key);
        signal.removeEventListener("abort", stop);
      }
    }

    attached.add(key);
    let ticket: Ticket;
    try {
      ticket = await acquire();
    } catch (error) {
      attached.delete(key);
      throw error;
    }
    const call = "call:" + key;
    // 拒绝时就订阅，避免额度在插件调用 wait 之前归还。再次申请或退出时撤掉未用的订阅。
    function listen(names: string[]) {
      const ready = Promise.withResolvers<void>();
      function finish() {
        for (const name of names) exclude(waiting, name, finish);
        ready.resolve();
      }
      for (const name of names) include(waiting, name, finish);
      return { finish, promise: ready.promise };
    }
    let denied: ReturnType<typeof listen> | undefined;
    function active() {
      signal.throwIfAborted();
      if (!state.ticket(key, ticket.run)) throw new Error(action + "：执行已结束");
    }
    const lease: Lease = {
      setUsage(value) {
        active();
        const next = uses(value);
        const held = state.get(key)!.task.uses;
        denied?.finish();
        denied = undefined;
        if (isBlocked(key) && Object.entries(next).some(([name, n]) => n > (held[name] ?? 0))) {
          denied = listen([call]);
          return { ok: false, paused: true, reasons: [] };
        }
        const result = publish(state.setUsage(ticket, next), { before: held });
        if (result.ok) return result;
        denied = listen([call, ...result.reasons.map(r => r.name)]);
        return { ok: false, reasons: result.reasons.map(reason) };
      },
      async wait() {
        active();
        // 没有先申请时仍等任一变化。额度变化与暂停可能同轮发生，恢复后才能重试。
        let next = denied ?? listen([""]);
        denied = undefined;
        for (;;) {
          signal.addEventListener("abort", next.finish, { once: true });
          await next.promise;
          signal.removeEventListener("abort", next.finish);
          active();
          if (!isBlocked(key)) return;
          next = listen([call]);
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
      if (!info.retain()) publish(state.settle(ticket, ok));
    }
  }

  function targets(batchId: string, id?: string) {
    const scope = JSON.stringify(id === undefined ? [batchId] : [batchId, id]);
    return [...owners.get(scope) ?? []];
  }

  function control(batchId: string, id: string | undefined, pause: boolean) {
    const path = id === undefined ? [batchId] : [batchId, id];
    const scope = JSON.stringify(path);
    const group = blocked.get(batchId);
    if (pause === !!group?.has(id)) return;
    const affected = new Set(owners.get(scope));
    for (const { key } of watching.get(scope) ?? []) affected.add(key);
    const suspended = !pause ? [...affected].filter(key => waiting.has("call:" + key) && isBlocked(key)) : [];
    for (const position of watching.get(scope) ?? []) {
      // 同一位置可以既被整批暂停又被单项暂停。另一层仍暂停时可运行人数不变。
      if (group?.has(id === undefined ? position.id : undefined)) continue;
      waiters.get(position.key)!.ready += pause ? -1 : 1;
    }
    if (pause) include(blocked, batchId, id);
    else {
      exclude(blocked, batchId, id);
      for (const key of suspended) if (!isBlocked(key)) wake("call:" + key);
    }
    const keys: string[] = [];
    for (const key of affected) {
      const status = state.get(key)?.status;
      if (pause ? status === "pending" && isBlocked(key) : status === "paused" && !isBlocked(key)) keys.push(key);
    }
    if (keys.length) publish(pause ? state.pause(keys) : state.resume(keys));
    else wake();
  }

  function cleanup(batchId: string, id?: string) {
    const keys = targets(batchId, id);
    if (keys.some(key => attached.has(key) || ["pending", "paused", "running"].includes(state.get(key)!.status))) {
      throw new Error(batchId + "：只能清理终态调度记录");
    }
    const removed = state.cleanup(keys);
    for (const key of removed.result) {
      for (const scope of scopes(items.get(key)!.path)) exclude(owners, scope, key);
      items.delete(key);
    }
    publish(removed);
  }

  const dispatchAPI = { check, execute, recover, watch, policyFor } satisfies Dispatch;
  return {
    ...dispatchAPI, subscribe, cleanup, available,
    registeredPolicy: (batchId: string) => batches.get(batchId),
    get revision() { return state.revision; },
    snapshot() {
      return {
        state: state.snapshot(),
        policies: Array.from(batches, ([batchId, policy]) => ({ batchId, policy: structuredClone(policy) })),
        entries: Array.from(items, ([key, item]) => ({ key, ...structuredClone(item) })),
        blocks: [...blocked].flatMap(([batch, ids]) => Array.from(ids, id => id === undefined ? [batch] : [batch, id])),
      };
    },
    disposeBatch(batchId: string) {
      cleanup(batchId);
      batches.delete(batchId);
      blocked.delete(batchId);
    },
    block(batchId: string, id?: string) { control(batchId, id, true); },
    unblock(batchId: string, id?: string) { control(batchId, id, false); },
    setLimit(name: string, limit: number) {
      known(name);
      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error(name + "：上限需要非负安全整数");
      publish(state.setLimit("shared:" + name, limit));
    },
    usage(): Quotas {
      return Object.fromEntries(Array.from(shared, ([name, pool]) => [name.slice(7), pool.used]));
    },
    inspect(batchIds?: ReadonlySet<string>) {
      const keys = batchIds ? [...batchIds].flatMap(batch => targets(batch)) : [...items.keys()];
      return keys.map(key => state.get(key)!).sort(rank).map(({ task, status }) => {
        const key = task.id;
        const item = items.get(key)!;
        const reasons = state.diagnose(key).filter(r => r.kind === "quota").map(reason);
        // 内部尚未接回的项逻辑上仍在等候，不是管理员暂停的项。
        const visible = status === "paused" && !pending.has(key) && !isBlocked(key) ? "pending" : status;
        return { batchId: item.batchId, id: item.id, action: item.action, path: item.path.slice(), status: visible, reasons };
      });
    },
    pause(batchId: string, id: string) { control(batchId, id, true); },
    resume(batchId: string, id: string) { control(batchId, id, false); },
  };
}
