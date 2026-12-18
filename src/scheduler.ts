import { isDeepStrictEqual } from "node:util";
import { State, type Change, type Commit, type Ticket } from "../vendor/scheduler-core/src/state.ts";
import { nested } from "./bindings.ts";
import { isStringArray, object, type Admission, type CallStatus, type Dispatch, type Invocation, type Json, type Lease,
  type Quotas, type Registry, type Schedule, type Task } from "./model.ts";
import { readQuotas } from "./request.ts";

type Shortage = Extract<Admission, { ok: false }>["reasons"][number];
type Event = { revision: number; kind: Change["kind"] };
type Item = Pick<Invocation, "batchId" | "id" | "path" | "action"> & { version: string };

function plain(value: unknown): boolean {
  return object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

// 只有前缀由宿主分配。额度名、批次和项名均可包含分隔符。
function reason({ name, used, limit, amount }: Omit<Shortage, "scope">): Shortage {
  const scope = name.startsWith("shared:") ? "shared" : "batch";
  return { name: name.slice(name.indexOf(":") + 1), scope, used, limit, amount };
}

export function createScheduler(
  limits: Quotas, snapshot?: unknown, onAvailable?: (revision: number, available: Quotas, notify: boolean) => void,
) {
  if (snapshot !== undefined && !object(snapshot)) throw new Error("调度快照需要对象");
  const state = snapshot === undefined ? initialState(limits) : State.restore(snapshot.state);
  const { quotas } = state.usage();
  const shared = new Set(Object.keys(quotas).filter(k => k.startsWith("shared:")).map(k => k.slice(7)));
  const batches = new Map<string, Required<Schedule>>();
  const items = new Map<string, Item>();
  const blocked = new Map<string, string[]>();
  const waiters = new Map<string, Set<string[]>>();
  const pending = new Map<string, (ticket: Ticket) => void>();
  const attached = new Set<string>();
  const listeners = new Set<(event: Event) => void>();
  const waiting = new Set<() => void>();
  let generation = 0;
  let scheduled = false;

  function available(): Quotas {
    const { quotas } = state.usage();
    return Object.fromEntries(Array.from(shared, name => {
      const { limit, used } = quotas["shared:" + name];
      return [name, Math.max(0, limit - used)];
    }));
  }

  let previous = onAvailable && available();

  function initialState(limits: Quotas) {
    if (!plain(limits)) throw new Error("limits 需要额度表");
    const values = readQuotas(limits, "limits", "limits");
    return new State({ limits: Object.fromEntries(Object.entries(values).map(([k, n]) => ["shared:" + k, n])) });
  }

  // 从批次身份派生独立前缀，清理后不能把另一批仍在使用的额度分给新批次。
  function prefix(batchId: string) {
    return "batch-" + Buffer.from(JSON.stringify(batchId)).toString("base64url") + ":";
  }

  function isBlocked(key: string) {
    // 票据和额度归原调用；共享工作仅在所有当前等待位置都暂停时停发。
    for (const [batchId, id] of waiters.get(key) ?? [items.get(key)!.path]) {
      if (!blocked.has(JSON.stringify([batchId])) && !blocked.has(JSON.stringify([batchId, id]))) return false;
    }
    return true;
  }

  function watch(key: string, path: string[], signal: AbortSignal) {
    const paths = waiters.get(key) ?? new Set<string[]>();
    waiters.set(key, paths);
    paths.add(path);
    if (paths.size > 1) refresh(key);
    // 调额可能已排入一次派发；退出要在同一轮 abort 内生效。
    function leave() {
      if (!paths.delete(path)) return;
      signal.removeEventListener("abort", leave);
      if (!paths.size) waiters.delete(key);
      else refresh(key);
    }
    signal.addEventListener("abort", leave, { once: true });
    return leave;
  }

  function refresh(key: string) {
    const status = state.get(key)?.status;
    if (status === "pending" && isBlocked(key)) publish(state.pause([key]));
    else if (status === "paused" && !isBlocked(key)) publish(state.resume([key]));
    else if (status === "running") wake();
  }

  function known(name: string) {
    if (!shared.has(name)) throw new Error("未知额度：" + name);
  }

  function demand(action: string, uses: Quotas) {
    if (!plain(uses)) throw new Error("$" + action + ".uses 需要额度表");
    const pairs = Object.entries(readQuotas(uses, "$" + action + ".uses", "uses"));
    for (const [name] of pairs) known(name);
    return pairs;
  }

  function policyFor(batchId: string, schedule: unknown) {
    if (!object(schedule) || !plain(schedule) || Object.keys(schedule).some(k => k !== "limits" && k !== "priority")) {
      throw new Error("schedule 只接受 limits 和 priority");
    }
    const { priority = 0, limits = {} } = schedule;
    if (typeof priority !== "number" || !Number.isSafeInteger(priority)) throw new Error("schedule.priority 需要安全整数");
    if (!plain(limits)) throw new Error("schedule.limits 需要额度表");
    const policy = { priority, limits: readQuotas(limits, "schedule.limits", "limits") };
    for (const name of Object.keys(policy.limits)) known(name);
    const batch = batches.get(batchId);
    if (batch && !isDeepStrictEqual(batch, policy)) throw new Error(batchId + "：同批次 schedule 不一致");
    return batch ?? policy;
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
      blocked.set(JSON.stringify(path), path.slice());
    }
    for (const row of entries) {
      if (!object(row)) throw new Error("调度快照调用格式错误");
      const { key, batchId, id, path, action, version } = row;
      if (typeof key !== "string" || items.has(key) || typeof batchId !== "string" || !batches.has(batchId)
        || typeof id !== "string" || typeof action !== "string" || typeof version !== "string"
        || !isStringArray(path) || path[0] !== batchId || path[1] !== id
        || !state.get(key)) throw new Error("调度快照调用与内核记录不一致");
      items.set(key, { batchId, id, path: path.slice(), action, version });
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
        publish(state.settle(state.ticket(key, entry.run)!, status === "done"), false);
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

  // 每轮由 State 决定全部可派发项；这里只关联正在等待选取的调用。
  function dispatch() {
    scheduled = false;
    for (;;) {
      // 还未接回的原队列项没有进程内等待者，不能替它们领取新票。
      const selected = state.select(ids => ids.find(id => pending.has(id)) ?? null);
      const ticket = selected.result;
      if (!ticket) return;
      const resolve = pending.get(ticket.id)!;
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

  function wake() {
    generation++;
    for (const resume of waiting) resume();
  }

  function publish<T>({ delta, result }: Commit<T>, notify = true): T {
    if (!delta) return result;
    const { revision, change } = delta;
    const { kind } = change;
    // 同步捕获本次提交的余量；异步订阅后再回查会漏掉同一轮内的短暂越界。
    if (onAvailable && ((kind === "limit" && change.name.startsWith("shared:"))
      || kind === "running" || kind === "usage" || kind === "succeeded" || kind === "failed")) {
      const next = available();
      if (!isDeepStrictEqual(previous, next)) {
        previous = next;
        onAvailable(revision, next, notify);
      }
    }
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
    const batchLimits = policy.limits;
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
        const added = state.add({ id: key, priority: policy!.priority, uses: initial });
        items.set(key, { batchId, id, path: path.slice(), action, version: info.binding.version });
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
    let deniedAt: number | undefined;
    function active() {
      signal.throwIfAborted();
      if (!state.ticket(key, ticket.run)) throw new Error(action + "：执行已结束");
    }
    const lease: Lease = {
      setUsage(value) {
        active();
        const next = uses(value);
        if (isBlocked(key)) {
          const held = state.get(key)!.task.uses;
          if (Object.entries(next).some(([name, n]) => n > (held[name] ?? 0))) {
            deniedAt = generation;
            return { ok: false, paused: true, reasons: [] };
          }
        }
        const result = publish(state.setUsage(ticket, next));
        deniedAt = result.ok ? undefined : generation;
        return result.ok ? result : { ok: false, reasons: result.reasons.map(reason) };
      },
      async wait() {
        active();
        // 申请失败到插件决定等待之间，额度可能已归还。
        const since = deniedAt ?? generation;
        deniedAt = undefined;
        if (since !== generation && !isBlocked(key)) return;
        const wake = Promise.withResolvers<void>();
        const resume = () => { if (!isBlocked(key)) wake.resolve(); };
        const abort = () => wake.resolve();
        waiting.add(resume);
        signal.addEventListener("abort", abort, { once: true });
        try {
          await wake.promise;
          active();
        } finally {
          waiting.delete(resume);
          signal.removeEventListener("abort", abort);
        }
      },
    };
    let ok = false;
    try {
      const value = await start(lease);
      ok = true;
      return value;
    } finally {
      attached.delete(key);
      if (!info.retain()) publish(state.settle(ticket, ok));
    }
  }

  function targets(batchId: string, id?: string) {
    return [...items].filter(([, item]) => item.batchId === batchId && (id === undefined || item.id === id))
      .map(([key]) => key);
  }

  function control(batchId: string, id: string | undefined, pause: boolean) {
    const path = id === undefined ? [batchId] : [batchId, id];
    const scope = JSON.stringify(path);
    if (pause === blocked.has(scope)) return;
    if (pause) blocked.set(scope, path);
    else blocked.delete(scope);
    const keys = [...items.keys()].filter(key => {
      const status = state.get(key)!.status;
      return pause ? status === "pending" && isBlocked(key) : status === "paused" && !isBlocked(key);
    });
    if (keys.length) publish(pause ? state.pause(keys) : state.resume(keys));
    else wake();
  }

  function cleanup(batchId: string, id?: string) {
    const keys = targets(batchId, id);
    if (keys.some(key => attached.has(key) || ["pending", "paused", "running"].includes(state.get(key)!.status))) {
      throw new Error(batchId + "：只能清理终态调度记录");
    }
    const removed = state.cleanup(keys);
    for (const key of removed.result) items.delete(key);
    publish(removed);
  }

  const dispatchAPI: Dispatch = { check, execute, recover, watch };
  return {
    ...dispatchAPI, subscribe, cleanup, available,
    get revision() { return state.revision; },
    snapshot() {
      return {
        state: state.snapshot(),
        policies: Array.from(batches, ([batchId, policy]) => ({ batchId, policy: structuredClone(policy) })),
        entries: Array.from(items, ([key, item]) => ({ key, ...structuredClone(item) })),
        blocks: structuredClone([...blocked.values()]),
      };
    },
    disposeBatch(batchId: string) {
      cleanup(batchId);
      batches.delete(batchId);
      for (const [key, path] of blocked) if (path[0] === batchId) blocked.delete(key);
    },
    block(batchId: string, id?: string) { control(batchId, id, true); },
    unblock(batchId: string, id?: string) { control(batchId, id, false); },
    setLimit(name: string, limit: number) {
      known(name);
      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error(name + "：上限需要非负安全整数");
      publish(state.setLimit("shared:" + name, limit));
    },
    usage(): Quotas {
      const { quotas } = state.usage();
      return Object.fromEntries(Array.from(shared, name => [name, quotas["shared:" + name].used]));
    },
    inspect() {
      return state.query().map(key => {
        const item = items.get(key)!;
        const reasons = state.diagnose(key).filter(r => r.kind === "quota").map(reason);
        return { batchId: item.batchId, id: item.id, action: item.action, path: item.path.slice(), status: state.get(key)!.status, reasons };
      });
    },
    pause(batchId: string, id: string) { control(batchId, id, true); },
    resume(batchId: string, id: string) { control(batchId, id, false); },
  };
}
