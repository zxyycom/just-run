import { isDeepStrictEqual } from "node:util";
import { State, type Change, type Commit, type Ticket } from "../vendor/scheduler-core/src/state.ts";
import { nested } from "./bindings.ts";
import { object, type Admission, type Dispatch, type Invocation, type Json, type Lease,
  type Quotas, type Registry, type Schedule, type Task } from "./model.ts";
import { readQuotas } from "./request.ts";

type Shortage = Extract<Admission, { ok: false }>["reasons"][number];
type Event = { revision: number; kind: Change["kind"] };
type Item = Pick<Invocation, "batchId" | "id" | "path" | "action">;

function plain(value: unknown): boolean {
  return object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

// 只有前缀由宿主分配。额度名、批次和项名均可包含分隔符。
function reason({ name, used, limit, amount }: Omit<Shortage, "scope">): Shortage {
  const scope = name.startsWith("shared:") ? "shared" : "batch";
  return { name: name.slice(name.indexOf(":") + 1), scope, used, limit, amount };
}

export function createScheduler(limits: Quotas) {
  if (!plain(limits)) throw new Error("limits 需要额度表");
  const shared = readQuotas(limits, "limits", "limits");
  const state = new State({ limits: Object.fromEntries(Object.entries(shared).map(([k, n]) => ["shared:" + k, n])) });
  const batches = new Map<string, { policy: Required<Schedule>; prefix: string; initialized: boolean }>();
  const items = new Map<string, Item>();
  const pending = new Map<string, (ticket: Ticket) => void>();
  const listeners = new Set<(event: Event) => void>();
  let sequence = 0;
  let scheduled = false;

  function known(name: string) {
    if (typeof name !== "string" || !Object.hasOwn(shared, name)) throw new Error("未知额度：" + name);
  }

  function demand(action: string, uses: Quotas) {
    if (!plain(uses)) throw new Error("$" + action + ".uses 需要额度表");
    const pairs = Object.entries(readQuotas(uses, "$" + action + ".uses", "uses"));
    for (const [name] of pairs) known(name);
    return pairs;
  }

  function policyFor(batchId: string, schedule: Schedule) {
    if (!plain(schedule) || Object.keys(schedule).some(k => k !== "limits" && k !== "priority")) {
      throw new Error("schedule 只接受 limits 和 priority");
    }
    const { priority = 0, limits = {} } = schedule;
    if (!Number.isSafeInteger(priority)) throw new Error("schedule.priority 需要安全整数");
    if (!plain(limits)) throw new Error("schedule.limits 需要额度表");
    const policy = { priority, limits: readQuotas(limits, "schedule.limits", "limits") };
    for (const name of Object.keys(policy.limits)) known(name);
    const batch = batches.get(batchId);
    if (batch && !isDeepStrictEqual(batch.policy, policy)) throw new Error(batchId + "：同批次 schedule 不一致");
    return batch ?? { policy, prefix: batches.size + ":", initialized: false };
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
    batches.set(batchId, batch);
  }

  function subscribe(listener: (event: Event) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // 每轮由 State 决定全部可派发项；这里只关联正在等待选取的调用。
  function dispatch() {
    scheduled = false;
    for (;;) {
      const selected = state.select();
      const ticket = selected.result;
      if (!ticket) return;
      const resolve = pending.get(ticket.id)!;
      pending.delete(ticket.id);
      publish(selected);
      resolve(ticket);
    }
  }

  function publish<T>({ delta, result }: Commit<T>): T {
    if (!delta) return result;
    const { revision, change: { kind } } = delta;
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
    if (!scheduled && kind !== "running" && pending.size) {
      scheduled = true;
      queueMicrotask(dispatch);
    }
    return result;
  }

  async function execute(info: Invocation, start: (lease: Lease) => Promise<Json>): Promise<Json> {
    const { batchId, id, path, action, signal } = info;
    signal.throwIfAborted();
    const batch = policyFor(batchId, info.schedule);
    const { prefix, policy } = batch;
    function uses(value: Quotas): Quotas {
      const result: Quotas = {};
      for (const [name, n] of demand(action, value)) {
        result["shared:" + name] = n;
        if (Object.hasOwn(policy.limits, name)) result[prefix + name] = n;
      }
      return result;
    }

    const initial = uses(info.binding.uses === undefined ? {} : info.binding.uses);
    if (!batch.initialized) {
      batches.set(batchId, batch);
      for (const [name, n] of Object.entries(policy.limits)) publish(state.setLimit(prefix + name, n));
      batch.initialized = true;
    }

    const key = String(++sequence);
    const selected = Promise.withResolvers<Ticket>();
    function stop() {
      if (!pending.delete(key)) return;
      publish(state.stop([key]));
      selected.reject(signal.reason);
    }
    signal.throwIfAborted();
    const added = state.add({ id: key, priority: policy.priority, uses: initial });
    items.set(key, { batchId, id, path: path.slice(), action });
    pending.set(key, selected.resolve);
    signal.addEventListener("abort", stop, { once: true });
    publish(added);
    const ticket = await selected.promise.finally(() => signal.removeEventListener("abort", stop));

    let deniedAt: number | undefined;
    function active() {
      signal.throwIfAborted();
      if (!state.ticket(key, ticket.run)) throw new Error(action + "：执行已结束");
    }
    const lease: Lease = {
      setUsage(value) {
        active();
        const result = publish(state.setUsage(ticket, uses(value)));
        deniedAt = result.ok ? undefined : state.revision;
        return result.ok ? result : { ok: false, reasons: result.reasons.map(reason) };
      },
      async wait() {
        active();
        // 申请失败到插件决定等待之间，额度可能已归还。
        const since = deniedAt ?? state.revision;
        deniedAt = undefined;
        if (since !== state.revision) return;
        const wake = Promise.withResolvers<void>();
        const resume = () => wake.resolve();
        const off = subscribe(resume);
        signal.addEventListener("abort", resume, { once: true });
        try {
          await wake.promise;
          active();
        } finally {
          off();
          signal.removeEventListener("abort", resume);
        }
      },
    };
    let ok = false;
    try {
      signal.throwIfAborted();
      const value = await start(lease);
      signal.throwIfAborted();
      ok = true;
      return value;
    } finally {
      publish(state.settle(ticket, ok));
    }
  }

  function targets(batchId: string, id?: string) {
    return [...items].filter(([, item]) => item.batchId === batchId && (id === undefined || item.id === id))
      .map(([key]) => key);
  }

  function control(batchId: string, id: string, operation: "pause" | "resume") {
    const keys = targets(batchId, id).filter(key => pending.has(key));
    publish(state[operation](keys));
  }

  const dispatchAPI: Dispatch = { check, execute };
  return {
    ...dispatchAPI, subscribe,
    setLimit(name: string, limit: number) {
      known(name);
      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error(name + "：上限需要非负安全整数");
      publish(state.setLimit("shared:" + name, limit));
    },
    usage(): Quotas {
      const { quotas } = state.usage();
      return Object.fromEntries(Object.keys(shared).map(name => [name, quotas["shared:" + name].used]));
    },
    inspect() {
      return state.query().map(key => {
        const item = items.get(key)!;
        const reasons = state.diagnose(key).filter(r => r.kind === "quota").map(reason);
        return { ...item, path: item.path.slice(), status: state.get(key)!.status, reasons };
      });
    },
    pause(batchId: string, id: string) { control(batchId, id, "pause"); },
    resume(batchId: string, id: string) { control(batchId, id, "resume"); },
    cleanup(batchId: string, id?: string) {
      const keys = targets(batchId, id);
      if (keys.some(key => pending.has(key) || state.get(key)!.status === "running")) {
        throw new Error(batchId + "：只能清理终态调度记录");
      }
      const removed = state.cleanup(keys);
      for (const key of removed.result) items.delete(key);
      publish(removed);
    },
  };
}
