import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { asJson, digest } from "@just-run/contracts/json";
import { nested } from "@just-run/contracts/slots";
import { OptionalPackageMissing } from "@just-run/contracts/bindings";
import { validate } from "@just-run/schema";
import { preflight, slotResults } from "@just-run/schema/preflight";
import { withActionDepth } from "./depth.ts";
import { createFaults, type FaultChange, type FaultState } from "./faults.ts";
import {
  compose, isStringArray, isUnsettledCall, object, type Binding, type CallStatus, type CliContext, type Context, type Dispatch,
  type Invocation, type Json, type Lease, type Load, type Registry, type Schedule, type Task,
} from "@just-run/contracts";
import { rejectRelations } from "./local-policy.ts";

// 已确认的终态失败仅结束当前调用，嵌套调用抛错不能替父项确认。
class ConfirmedFailure extends Error {
  callId = "";
}

// 调用方可区分动作执行失败和回包契约失败，无需包装插件或再次校验其输出。
export class InvalidActionResult extends Error {}

// 只有未结算的调用向外传播待核对状态，不能把确认失败的子项也当作可接续。
export class UnconfirmedCall extends Error {
  // 仅当根动作还在求键时记录中断的槽位；不能把普通业务或共享键命中当成未外发。
  keyChild?: string[];
}

export type Call = {
  callId: string;
  action: string;
  version: string;
  key?: string;
  // 组合以 callId 登记独立策略时，仍随最外层批次清理。
  childBatchOf?: string;
  positions: Record<string, string>;
  progress?: Json;
  report?: Json;
  origin?: { path: string[]; input: Json };
  state: { status: Exclude<CallStatus, "done"> } | { status: "done"; result: Json };
};

type Position = { batchId: string; description: string; call?: Call };
type Batch = {
  positions: string[];
  children?: Set<string>;
  deferred?: { owned: Set<string>; targets: string[]; index: number };
};
type Completion = { value: Json } | { error: unknown };
type Flight = {
  controller: AbortController; result: Promise<Json>; discard?: AbortController;
  // 最后一人停止后可能仍须等真实结算。需求数与仍应交付结果的接收者不同。
  waiters: number; listeners: Set<(outcome: Completion) => void>;
};
export type DeclaredBinding = Binding & { declaration?: string };

function pathOf(at: string): string[] {
  const path: unknown = JSON.parse(at);
  if (!isStringArray(path) || path.length < 2 || JSON.stringify(path) !== at) {
    throw new Error("调用快照位置错误");
  }
  return path;
}

function isPositionMap(value: unknown): value is Record<string, string> {
  return object(value) && Object.keys(value).length > 0 && isStringArray(Object.values(value));
}

// 保存时每个输入、结果、报告和接续值各自受限，恢复时不能让所有批次共用一份请求预算。
function readCall(value: unknown): Call {
  if (!object(value) || !isPositionMap(value.positions) || !object(value.state)) throw new Error("调用快照格式错误");
  const { callId, action, version, positions, key, childBatchOf, origin, report, progress, state } = value;
  if (typeof callId !== "string" || !callId || typeof action !== "string" || typeof version !== "string"
    || (key !== undefined && typeof key !== "string") || (childBatchOf !== undefined && typeof childBatchOf !== "string")) {
    throw new Error("调用快照身份无效");
  }
  const { status, result } = state;
  if (!isUnsettledCall(status) && status !== "failed" && status !== "cancelled" && status !== "done") {
    throw new Error("调用快照状态无效");
  }
  const record: Call = {
    callId, action, version, positions: { ...positions },
    state: status === "done" ? { status, result: asJson(result, "调用快照结果") } : { status },
  };
  if (key !== undefined) record.key = key;
  if (childBatchOf !== undefined) record.childBatchOf = childBatchOf;
  if (origin !== undefined) {
    if (!object(origin) || !isStringArray(origin.path) || !Object.hasOwn(positions, JSON.stringify(origin.path))) {
      throw new Error("调用快照原位置错误");
    }
    record.origin = { path: origin.path.slice(), input: asJson(origin.input, "调用快照输入") };
  } else if (status === "queued" || status === "running") throw new Error("调用快照缺少原调用位置");
  if (report !== undefined) record.report = asJson(report, "调用快照进度");
  if (progress !== undefined) record.progress = asJson(progress, "调用快照接续信息");
  return record;
}

function bindingFor(registry: Registry, action: string): DeclaredBinding {
  const binding = registry.get(action);
  if (!binding) throw new Error("$" + action + "：未绑定实例");
  return binding;
}

// 父调用直接命中时也要识别嵌套实例的版本变化。
function describe(registry: Registry, action: string, input: Json, managed: boolean) {
  const versions = new Map<string, string>();
  const revisions = new Map<string, string>();
  function collect(name: string, value: Json): void {
    const binding = bindingFor(registry, name);
    if (!managed && binding.uses !== undefined) throw new Error("$" + name + "：声明 uses 需要调度器");
    versions.set(name, binding.version);
    if (binding.revision) revisions.set(name, binding.revision);
    for (const item of nested(binding, value).values()) collect(item.action, item.input);
  }
  collect(action, input);
  // 只纳入本次沿槽位实际引用的绑定。无修订号时保持旧位置和显式键字节不变。
  const scope = revisions.size ? [Object.fromEntries(revisions)] : [];
  return { description: digest([action, input, Object.fromEntries(versions), ...scope]), scope };
}

type Change = "call" | FaultChange;

export function createRuntime(
  registry: Registry, snapshot: unknown = [], dispatch?: Dispatch,
  checkpoint?: (kind: Change) => Promise<void>, faultState?: FaultState,
  originFor?: (batchId: string, childOf?: string) => { bindings: Registry; schedule: Schedule },
) {
  if (!Array.isArray(snapshot)) throw new Error("调用快照格式错误");
  const records = new Map<string, { call: Call; first?: string; count: number }>();
  const positions = new Map<string, Position>();
  const batches = new Map<string, Batch>();
  const shared = new Map<string, Call>();
  const active = new Map<string | Call, Flight>();
  const releaseAfter = new Map<string | Call, string>();
  // 只跟踪调用快照中的位置增删；同键命中终态也会增加位置。
  let positionRevision = 0;
  let progressRevision = 0;

  function batch(id: string) {
    let group = batches.get(id);
    if (!group) {
      group = { positions: [] };
      batches.set(id, group);
    }
    return group;
  }

  function register(at: string, position: Position) {
    const group = batch(position.batchId);
    const added = !positions.has(at);
    if (added) group.positions.push(at);
    positions.set(at, position);
    // 组合的平铺清单要补入新位置；重进旧位置则不能再假设它已结算。
    if (!releaseAfter.size) return;
    const owner = records.get(position.batchId)?.call.childBatchOf;
    const root = owner === undefined ? group : batches.get(owner);
    if (!root?.deferred) return;
    if (!added) delete root.deferred;
    else if (root.deferred.targets !== group.positions) root.deferred.targets.push(at);
  }

  function childBatch(record: Call, owner: string) {
    if (record.childBatchOf !== undefined && record.childBatchOf !== owner) {
      const prior = batches.get(record.childBatchOf);
      prior?.children?.delete(record.callId);
      delete prior?.deferred;
    }
    record.childBatchOf = owner;
    const group = batch(owner);
    (group.children ??= new Set()).add(record.callId);
    delete group.deferred;
  }

  // 迟到的结算不能移除已经由同键重试接管的记录。
  function finish(record: Call, status: "failed" | "cancelled") {
    record.state = { status };
    if (record.key && shared.get(record.key) === record) shared.delete(record.key);
  }

  // 降额淘汰初次申请时，调度票和调用必须同步结束，包括尚未接回的原单。
  function rejectQueued(record: Call) {
    if (record.state.status === "queued") finish(record, "failed");
  }

  for (const record of snapshot.map(readCall)) {
    if (records.has(record.callId)) throw new Error("调用快照身份重复");
    if (record.childBatchOf !== undefined) childBatch(record, record.childBatchOf);
    const keys = Object.keys(record.positions);
    records.set(record.callId, { call: record, first: keys[0], count: keys.length });
    const owner = pathOf(keys[0]);
    if (record.origin && JSON.stringify(record.origin.path) !== keys[0]) throw new Error("调用快照原位置错误");
    for (const at of keys) {
      if (positions.has(at)) throw new Error("调用快照位置重复：" + at);
      const [batchId] = at === keys[0] ? owner : pathOf(at);
      register(at, { batchId, description: record.positions[at], call: record });
    }
    dispatch?.recover({
      callId: record.callId, path: owner, action: record.action, version: record.version, status: record.state.status,
      rejectQueued: () => rejectQueued(record),
    });
    if (record.key && record.state.status !== "failed" && record.state.status !== "cancelled") {
      if (shared.has(record.key)) throw new Error("调用快照存在重复的共享键");
      shared.set(record.key, record);
    }
  }

  // 保存失败后不能依赖未确认的内存状态继续返回结果、外发或归还占用。
  let failure: Error | undefined;
  function healthy() {
    if (failure) throw failure;
  }
  async function save(kind: Change = "call") {
    healthy();
    try {
      await checkpoint?.(kind);
    } catch (cause) {
      if (!failure) {
        failure = new Error("调用关键状态保存失败，已停止派发", { cause });
        // 求键也可能正在等依赖恢复。两层都按关停解除等待，不能误发外部取消。
        for (const work of active.values()) work.controller.abort("shutdown");
      }
    }
    healthy();
  }
  const faults = createFaults(faultState, checkpoint && save);

  async function drain() {
    while (active.size) await Promise.allSettled(Array.from(active.values(), work => work.result));
  }

  function status(batchId: string, id: string): CallStatus | undefined {
    return positions.get(JSON.stringify([batchId, id]))?.call?.state.status;
  }

  // 停止意向已保存、取消可能尚未送达：先撤下本位置的需求，只有独占原位置才有权撤票。
  function restoreStop(batchId: string, task: Task, bindings: Registry) {
    dispatch?.withdrawDemand?.(batchId, task.id);
    const at = JSON.stringify([batchId, task.id]);
    const position = positions.get(at);
    if (!position?.call) return;
    const record = position.call;
    if (record.state.status !== "queued" || record.progress !== undefined || record.report !== undefined
      || record.childBatchOf !== undefined || records.get(record.callId)?.count !== 1 || active.has(record) || active.has(at)) return;
    const { action, input } = task;
    const binding = bindings.get(action);
    if (!binding || record.action !== action || record.version !== binding.version || !isDeepStrictEqual(record.origin?.input, input)
      || nested(binding, input).size || position.description !== describe(bindings, action, input, true).description) return;
    if (!dispatch?.withdrawInitial?.(record.callId)) return;
    finish(record, "cancelled");
    return record.state;
  }

  function release(batchId: string, ephemeral: boolean) {
    healthy();
    const root: Batch = batches.get(batchId) ?? { positions: [] };
    const prior = ephemeral ? root.deferred : undefined;
    if (prior) delete root.deferred;
    const owned = prior?.owned ?? new Set([batchId, ...(root.children ?? [])]);
    const targets = prior?.targets ?? (root.children?.size
      ? [...owned].flatMap(id => batches.get(id)?.positions ?? [])
      : root.positions);
    // 已检查的终态位置不会自行重启。等阻塞项结算后从该项继续，不反复展开组合和扫描前缀。
    let index = prior?.index ?? 0;
    function defer(id: string | Call) {
      root.deferred = { owned, targets, index };
      releaseAfter.set(id, batchId);
    }
    // 首位置拥有调用，其他批次仅拥有引用。先检查整组，再同时移除位置和查重索引。
    for (; index < targets.length; index++) {
      const at = targets[index];
      if (active.has(at)) {
        if (!ephemeral) throw new Error(batchId + "：调用还在执行");
        return defer(at);
      }
      const call = positions.get(at)!.call;
      if (!call) continue;
      const refs = records.get(call.callId)!;
      // 临时首位置退出后工作已结算。仅在显式清理时才需要确定继任的首位置。
      if (!ephemeral) refs.first ??= Object.keys(call.positions)[0];
      if (refs.first !== at) continue;
      if (!ephemeral && refs.count > 1 && Object.keys(call.positions).some(key => !owned.has(positions.get(key)!.batchId))) {
        throw new Error(batchId + "：调用仍被其他批次引用");
      }
      const executing = active.has(call);
      if (executing || isUnsettledCall(call.state.status)) {
        if (!ephemeral) throw new Error(batchId + "：只能清理终态调用");
        // 等当前共享工作或同键接续结算。已停在待核对状态的调用不随别的批次重查。
        if (executing || (call.key && call.state.status !== "unconfirmed")) defer(call);
        return;
      }
    }
    for (const id of owned) if (ephemeral || id !== batchId) dispatch?.disposeBatch?.(id);
    for (const at of targets) {
      const { call } = positions.get(at)!;
      positions.delete(at);
      if (!call) continue;
      delete call.positions[at];
      positionRevision++;
      const refs = records.get(call.callId)!;
      if (refs.first === at) {
        delete refs.first;
        // 原票和组合子批已随首位置结算。剩余位置只继承终态，不接管原输入或调度归属。
        delete call.origin;
        delete call.childBatchOf;
      }
      if (--refs.count) continue;
      records.delete(call.callId);
      if (call.key && shared.get(call.key) === call) {
        if (!ephemeral) shared.delete(call.key);
        else {
          delete call.progress;
          delete call.report;
        }
      }
    }
    for (const id of owned) batches.delete(id);
  }

  // 每份工作只订阅一次结果；Promise 的回调不能撤销，不能在这里引用某位等待者的信号。
  function launch(id: string | Call, start: (signal: AbortSignal) => Promise<Json>) {
    const controller = new AbortController();
    const result = Promise.resolve().then(() => start(controller.signal)).finally(() => {
      active.delete(id);
      const batchId = releaseAfter.get(id);
      if (batchId !== undefined) {
        releaseAfter.delete(id);
        release(batchId, true);
      }
    });
    const flight: Flight = { controller, result, waiters: 0, listeners: new Set() };
    function deliver(outcome: Completion) {
      for (const listener of flight.listeners) listener(outcome);
      flight.listeners.clear();
    }
    void result.then(value => deliver({ value }), error => deliver({ error: failure ?? error }));
    active.set(id, flight);
    return flight;
  }

  // 位置共享异步求键，调用共享实际工作。两层都只在最后一位等待者退出时通知停止。
  function join(id: string | Call, signal: AbortSignal, start: (signal: AbortSignal) => Promise<Json>) {
    signal.throwIfAborted();
    const work = active.get(id) ?? launch(id, start);
    work.controller.signal.throwIfAborted();
    work.waiters++;
    return new Promise<Json>((resolve, reject) => {
      function stop() {
        if (--work.waiters === 0) {
          // 结果已提交但还在逐层返回时，迟到的取消不能再撤销随结果交付的资源。
          if (typeof id !== "string" && id.state.status === "done") return;
          // 最后一位用户停止时，等真实结算后再让宿主读取取消结果。
          work.controller.abort(signal.reason);
          if (signal.reason !== "shutdown") return;
        }
        work.listeners.delete(finish);
        reject(failure ?? new Error("已取消等待", { cause: signal.reason }));
      }
      function finish(outcome: Completion) {
        signal.removeEventListener("abort", stop);
        if ("value" in outcome) resolve(outcome.value);
        else reject(outcome.error);
      }
      work.listeners.add(finish);
      signal.addEventListener("abort", stop, { once: true });
    });
  }

  function run(
    tasks: readonly Task[], batchId: string, signal = new AbortController().signal,
    schedule: Schedule = {}, bindings: Registry = registry, load?: Load,
  ) {
    return runTasks(tasks, bindings, signal, schedule, [batchId], { load });
  }

  // 单次调用没有可重放的批次。仅保留显式键的结果；共享工作的首位等待者
  // 提前退出时，等后续等待者结算再一起回收原票。未确认的占用不能提前归还。
  async function call(
    action: string, input: Json, signal: AbortSignal, bindings?: Registry, options: { load?: Load; cli?: CliContext } = {},
  ) {
    const batchId = randomUUID();
    try {
      const task = { id: "default", action, input, sources: {} };
      const [row] = await runTasks([task], bindings, signal, {}, [batchId], options);
      return row.result;
    } catch (cause) {
      // 在回收临时位置前读结算事实。共享项仍在为其他等待者执行时，只取消本方等待。
      const record = positions.get(JSON.stringify([batchId, "default"]))?.call;
      if (!(cause instanceof UnconfirmedCall) && record && (record.state.status === "unconfirmed"
        || (record.state.status === "running" && !active.has(record)))) {
        throw new UnconfirmedCall("$" + action + "：调用结果待核对，不能直接重发", { cause });
      }
      throw cause;
    } finally {
      release(batchId, true);
    }
  }

  function environment(batchId: string, bindings: Registry | undefined, schedule: Schedule, load?: Load) {
    healthy();
    if (!object(schedule) || "scheduler" in schedule) throw new Error("schedule 需要对象，不能指定 scheduler");
    // 宿主已按关系选好可执行项，只把资源策略交给运行时。
    rejectRelations(schedule, "本地 run");
    if (!dispatch && Object.keys(schedule).length) throw new Error("指定 schedule 需要调度器");
    schedule = dispatch?.policyFor?.(batchId, schedule) ?? structuredClone(schedule);
    // 托管修订和纯代码环境的固定注册表可直接读；动态补绑只能写本次副本。
    const scoped = new Map<string, DeclaredBinding>();
    const frozen = load || (bindings && !originFor) ? scoped : bindings ?? registry;
    function bind(more: Registry) {
      for (const [name, binding] of more) {
        if (scoped.has(name)) continue;
        scoped.set(name, {
          ...binding, plugin: { ...binding.plugin }, slots: binding.slots?.slice(), uses: structuredClone(binding.uses),
        });
      }
    }
    if (frozen === scoped) bind(bindings ?? registry);

    // 钩子的 this 可写。静态表也要隔离实际取用的插件，同一次调用的求键和执行共用接收者。
    function forCall(name: string) {
      const prior = scoped.get(name);
      if (prior) return prior;
      const binding = bindingFor(frozen, name);
      const local = { ...binding, plugin: { ...binding.plugin } };
      scoped.set(name, local);
      return local;
    }

    // 替换参数和接续用的原输入可能包含初次预检时没有的调用。
    function checkInput(id: string, action: string, input: Json) {
      const actual = [{ id, action, input, sources: {} }];
      preflight(actual, frozen);
      dispatch?.check(actual, frozen, batchId, schedule);
    }

    function reserve(path: string[], action: string, input: Json) {
      const at = JSON.stringify(path);
      const { description, scope } = describe(frozen, action, input, !!dispatch);
      const position = positions.get(at) ?? { batchId: path[0], description };
      if (position.description !== description) throw new Error(at + "：请求描述或实例版本与原位置不一致");
      return { path, at, action, input, position, scope };
    }

    function requireReadOnly(action: string, here: string) {
      if (!bindingFor(frozen, action).readOnly) throw new Error(here + "：get、求键和只读实例只能调用只读动作");
    }
    return { batchId, schedule, frozen, load, bind, forCall, checkInput, reserve, requireReadOnly };
  }

  async function runTasks(
    tasks: readonly Task[], bindings: Registry | undefined, signal: AbortSignal, schedule: Schedule,
    base: string[], { parents = [], readOnly, prefix = "", load, cli }: {
      parents?: Call[]; readOnly?: boolean; prefix?: string; load?: Load; cli?: CliContext;
    },
  ): Promise<{ id: string; result: Json }[]> {
    const submitted = environment(base[0], bindings, schedule, load);
    preflight(tasks, submitted.frozen);

    // 在求键前进入一次；求键、调度与实际执行属于同一层，槽位和组合子项各自再进入。
    function evaluate(...args: Parameters<typeof evaluateAction>) {
      return withActionDepth(() => evaluateAction(...args));
    }

    async function evaluateAction(
      request: ReturnType<typeof submitted.reserve>, parent: AbortSignal, ancestors: Call[], caller: typeof submitted,
      command?: CliContext,
    ): Promise<Json> {
      const { path, at, action, input, position } = request;
      // 求键时父调用尚未登记，只有槽位路径能表明这是子调用；组合子批则保留祖先。
      const root = path.length === 2 && !ancestors.length;
      const binding = caller.forCall(action);
      const instance = prefix + action;
      const { plugin, version } = binding;
      const location = at + " $" + instance;
      register(at, position);

      function context(value: Json, signal: AbortSignal, execution?: { record: Call; lease?: Lease }, scope = caller): Context {
        const { schedule, load, bind, forCall, checkInput, reserve, requireReadOnly } = scope;
        const binding = forCall(action);
        const record = execution?.record;
        const slots = nested(binding, value);
        const checkResult = slotResults(binding, value, slots, location);
        function slotTarget(action: string, here: string) {
          const target = forCall(action);
          if (target.unavailable) throw new OptionalPackageMissing(here + " $" + action, target.unavailable);
          return target;
        }
        function managed(): Lease {
          healthy();
          signal.throwIfAborted();
          if (!execution?.lease) throw new Error(location + "：仅调度执行期间可使用 setUsage、requestUsage、cancelUsage 和 wait");
          return execution.lease;
        }
        async function access(expression: Json, explicit: boolean, replacement?: Json) {
          healthy();
          signal.throwIfAborted();
          if (!active.has(record ?? at)) throw new Error(location + "：调用已经结束");
          const item = slots.get(expression);
          if (!item) {
            if (!explicit) return expression;
            throw new Error(location + "：call 需要已声明槽位中的调用表达式");
          }
          const here = location + item.path;
          slotTarget(item.action, here);
          if (!explicit || !record || binding.readOnly) requireReadOnly(item.action, here);
          if (item.callback && replacement === undefined) throw new Error(here + "：回调需要通过 call 传入实参");
          const actual = replacement === undefined ? item.input : asJson(replacement, here);
          if (item.callback) validate(item.callback, "schema", actual, here + " 回调输入");
          if (replacement !== undefined) {
            if (load) {
              bind(await load(item.action, actual));
              signal.throwIfAborted();
              if (!active.has(record ?? at)) throw new Error(location + "：调用已经结束");
            }
            checkInput(here, item.action, actual);
          }
          // 同键跨批续查时，嵌套位置和额度仍归原始调用。
          const child = reserve([...(record?.origin?.path ?? path), item.path], item.action, actual);
          const result = await evaluate(child, signal, record ? [...ancestors, record] : ancestors, scope);
          // 共享的是目标结果；每个调用方都要按自己的槽位声明验收。
          if (item.callback) validate(item.callback, "resultSchema", result, here + " 回调返回");
          else checkResult?.(item.path, result);
          return result;
        }
        return {
          action, signal, faults: faults.access,
          // 入口只交给直接目标；求键、槽位求值和组合另建上下文。
          ...(execution && command && { cli: command }),
          get discardSignal() {
            // 子动作成功不等于借用已交付。只给实际需要回收的调用建立外层失败通知。
            const owner = active.get(ancestors[0] ?? record ?? at);
            if (!owner) throw new Error(location + "：调用已经结束");
            if (!owner.discard) {
              const discard = owner.discard = new AbortController();
              void owner.result.catch(() => discard.abort());
            }
            return owner.discard.signal;
          },
          [compose](tasks, local, policy, alias = "", localLoad?: Load) {
            signal.throwIfAborted();
            if (!record?.origin || record.state.status !== "running") throw new Error(location + "：只能在执行期间运行组合");
            rejectRelations(policy, location + " 组合内部");
            // 不能换批绕过原上限或替换原映射。合并后有冲突时由调度器按同批规则拒绝。
            let base = record.origin.path;
            let effective = schedule;
            if (policy && Object.keys(policy).length) {
              const remapping = (schedule.resources || schedule.map) && (policy.resources || policy.map);
              if (Object.keys(schedule.limits ?? {}).length || remapping) {
                effective = { ...schedule, limits: { ...schedule.limits, ...policy.limits } };
                if (policy.resources) effective.resources = { ...schedule.resources, ...policy.resources };
                if (policy.map) effective.map = { ...schedule.map, ...policy.map };
              } else {
                childBatch(record, records.get(base[0])?.call.childBatchOf ?? base[0]);
                base = [record.callId];
                effective = { ...schedule, ...policy };
              }
            }
            // 只能由声明组合的项目补齐动态绑定，冻结计划不能借用外层的加载权限。
            return runTasks(tasks, local, signal, effective, base, {
              parents: [...ancestors, record], readOnly: binding.readOnly, prefix: prefix + alias, load: localLoad,
            });
          },
          get input() { return value; },
          get: value => access(value, false),
          checkPermission(expression) {
            healthy();
            signal.throwIfAborted();
            const slot = slots.get(expression);
            if (!slot) throw new Error(location + "：权限检查需要已声明槽位中的调用表达式");
            slotTarget(slot.action, location + slot.path).plugin.default.checkPermission?.();
          },
          call: (expression, input) => access(expression, true, input),
          setUsage(uses) {
            const result = managed().setUsage(uses);
            if (result.ok) progressRevision++;
            return result;
          },
          async requestUsage(uses, options) {
            await managed().requestUsage(uses, options);
            progressRevision++;
          },
          cancelUsage(id) { return managed().cancelUsage(id); },
          async wait() { await managed().wait(); },
          fail(reason) {
            healthy();
            signal.throwIfAborted();
            if (record?.state.status !== "running") throw new Error(location + "：此阶段不能结束调用");
            const error = new ConfirmedFailure(reason);
            error.callId = record.callId;
            throw error;
          },
          report(progress) {
            healthy();
            signal.throwIfAborted();
            if (!record || record.state.status !== "running") throw new Error(location + "：此阶段不能报告进度");
            record.report = asJson(progress, location + " 进度");
            progressRevision++;
          },
          async save(progress) {
            healthy();
            signal.throwIfAborted();
            if (!record || record.state.status !== "running") throw new Error(location + "：此阶段不能保存进度");
            if (progress === null) throw new Error(location + "：接续信息不能为 null");
            record.progress = asJson(progress, location + " 接续信息");
            await save();
            signal.throwIfAborted();
          },
        };
      }

      // 只记录本次实际执行并验收过的约束。其他等待者（包括同位置并发）按自己的契约验收。
      let checkedResult: Binding["resultSchema"];
      async function execute(record: Call, signal: AbortSignal): Promise<Json> {
        healthy();
        if (!record.origin) throw new UnconfirmedCall(location + "：缺少原调用位置");
        const { origin } = record;
        // 接回方只提供等待位置。求键和等待仍在本方；接续、回调替换及后续嵌套均归原单。
        let scope = caller;
        const id = origin.path[0];
        const crossing = id !== caller.batchId || (parents.length > 0 && JSON.stringify(origin.path) !== at);
        if (!originFor && id !== caller.batchId) {
          const original = dispatch?.registeredPolicy?.(id);
          if (original) scope = environment(id, caller.frozen, original, caller.load);
        }
        if (originFor && crossing) {
          const group = records.get(id)?.call;
          const owner = originFor(id, group?.childBatchOf);
          let bindings = owner.bindings;
          if (parents.length) {
            // 托管组合的私有表只随整份计划的修订复用。$input 是例外，须重新绑定到原组合的实参。
            const { revision } = caller.forCall(action);
            let authorized = false;
            for (let i = prefix.indexOf("."); i !== -1; i = prefix.indexOf(".", i + 1)) {
              const root = bindings.get(prefix.slice(0, i));
              if (root?.[compose] && root.revision === revision) { authorized = true; break; }
            }
            if (!revision || !authorized) {
              throw new UnconfirmedCall(location + "：原组合修订不可用");
            }
            let container = group;
            for (let n = origin.path.length - 1; n >= 2; n--) {
              const parent = positions.get(JSON.stringify(origin.path.slice(0, n)))?.call;
              if (parent && parent.action + "." === prefix) { container = parent; break; }
            }
            if (!container?.origin || container.action + "." !== prefix) {
              throw new UnconfirmedCall(location + "：缺少原组合输入");
            }
            const input = container.origin.input;
            bindings = new Map(caller.frozen).set("input", {
              version: "local", readOnly: true, plugin: { default: () => input },
            });
          }
          scope = environment(id, bindings, owner.schedule);
        }
        const { frozen, reserve } = scope;
        const fresh = record.state.status === "queued";
        if (crossing || !fresh) {
          try {
            preflight([{ id: origin.path[1], action, input: origin.input, sources: {} }], frozen);
            reserve(origin.path, action, origin.input);
          } catch (cause) {
            if (!crossing || !originFor) throw cause;
            throw new UnconfirmedCall(location + "：原单绑定缺失或不一致", { cause });
          }
        }
        const binding = scope.forCall(action);
        const { plugin } = binding;
        const { progress } = record;
        // 固定组合本身不外发，重进同一请求后由每个子调用核对它自己的进度和位置。
        const resume = !fresh && !binding[compose];
        if (resume && (progress == null || !plugin.resume)) {
          record.state = { status: "unconfirmed" };
          dispatch?.unconfirmed?.(record.callId);
          await save();
          throw new Error(location + "：调用可能已发，缺少接续身份或 resume，须核对后再处理");
        }

        async function start(lease?: Lease): Promise<Json> {
          const execution = { record, lease };
          const ctx = context(structuredClone(origin.input), signal, execution, scope);
          let cancelling: Promise<boolean> | undefined;
          let unsettledChild = false;
          function stop() {
            if (signal.reason === "shutdown" || failure) return;
            // 停止通知不是结算。收尾期间的快照仍须保留原票和共享键。
            record.state = { status: "unconfirmed" };
            if (record.progress == null) {
              cancelling = Promise.resolve(true);
              return;
            }
            const cancel = plugin.cancel;
            if (!cancel) return;
            const identity = structuredClone(record.progress);
            cancelling = save().then(() => cancel(identity, ctx)).then(() => true, () => false);
          }
          // abort 监听器在发出信号的一方运行；取消钩子仍属于当前动作层。
          const onAbort = plugin.cancel ? AsyncLocalStorage.bind(stop) : stop;
          try {
            // 获配到进入动作之间可能已由 cancelQueued 结算，不能再走运行中取消。
            if (signal.aborted && record.state.status !== "cancelled") stop();
            signal.throwIfAborted();
            signal.addEventListener("abort", onAbort, { once: true });
            record.state = { status: "running" };
            if (checkpoint) await save();
            signal.throwIfAborted();
            healthy();
            const output = resume ? await plugin.resume!(structuredClone(progress!), ctx)
              : await plugin.default(ctx.input, ctx);
            signal.throwIfAborted();
            healthy();
            let result;
            try {
              result = asJson(output, location + " 结果");
              validate(binding, "resultSchema", result, location);
            } catch (cause) {
              throw new InvalidActionResult(cause instanceof Error ? cause.message : location + "：结果无效", { cause });
            }
            checkedResult = binding.resultSchema;
            record.state = { status: "done", result };
            delete record.origin;
            return result;
          } catch (error) {
            const confirmed = error instanceof ConfirmedFailure && error.callId === record.callId;
            unsettledChild = error instanceof UnconfirmedCall;
            if (unsettledChild) {
              // 冻结组合保留 running，重启后重进原位置。没有接续依据的普通父项不能重发。
              if (!signal.aborted && !binding[compose] && record.progress === undefined) {
                record.state = { status: "unconfirmed" };
              }
            } else if (!signal.aborted && !failure && (record.progress === undefined || confirmed)) finish(record, "failed");
            throw error;
          } finally {
            signal.removeEventListener("abort", onAbort);
            execution.lease = undefined;
            // 主函数退出且外部取消（如需）成功后才能结算；否则保持待核对。
            if (cancelling && await cancelling && !unsettledChild) finish(record, "cancelled");
            // 保存进度后异常退出的原单可由 resume 接回；在接回之前不能假定它会自行释放。
            if (record.state.status === "unconfirmed" || (record.state.status === "running" && !signal.aborted && !failure)) {
              dispatch?.unconfirmed?.(record.callId);
            }
            if (checkpoint && !failure) await save();
          }
        }

        if (!dispatch) return start();
        let admissionFailed = false;
        const info: Invocation = {
          callId: record.callId, batchId: origin.path[0], id: origin.path[1], path: origin.path,
          action: instance, binding, signal, checkpoint: checkpoint && save,
          rejectQueued() { admissionFailed = true; rejectQueued(record); },
          retain: () => !!failure || isUnsettledCall(record.state.status),
        };
        // 和调度器的 stop 在同一次 abort 中更新；快照不能看到“已停票 + 待发调用”。
        function cancelQueued() {
          if (signal.reason !== "shutdown" && record.state.status === "queued") finish(record, "cancelled");
        }
        if (signal.aborted) cancelQueued();
        else signal.addEventListener("abort", cancelQueued, { once: true });
        try {
          return await dispatch.execute(info, start);
        } catch (error) {
          healthy();
          if (checkpoint && (record.state.status === "cancelled" || admissionFailed)) await save();
          throw error;
        } finally {
          signal.removeEventListener("abort", cancelQueued);
        }
      }

      const result = await join(at, parent, async signal => {
        signal.throwIfAborted();
        healthy();
        let record = position.call;
        let linked = false;
        if (!record) {
          let key: string | undefined;
          if (plugin.key) {
            const copy = structuredClone(input);
            const value = await plugin.key(copy, context(copy, signal));
            signal.throwIfAborted();
            healthy();
            // 组合私有名和使用方的带点动作可能拼出同一实例名。只给有声明身份的本地绑定
            // 增加作用域；未带声明的旧快照和托管修订仍使用原键，别名仍按实际挂载隔离。
            const target = binding.declaration === undefined ? instance : [instance, binding.declaration];
            key = digest([target, version, asJson(value, location + " 查重键"), ...request.scope]);
            record = shared.get(key);
          }
          if (!record) {
            record = {
              callId: (root ? dispatch?.initialKey?.(path[0], path[1]) : undefined) ?? randomUUID(),
              action: instance, version, positions: {}, origin: { path, input }, state: { status: "queued" },
            };
            if (key) {
              record.key = key;
              shared.set(key, record);
            }
          } else {
            linked = true;
          }
          // 待核对时只阻止重发，不把新位置永久关联到旧调用。
          if (record.state.status !== "unconfirmed") {
            // 按实际关联顺序登记首位置。仅剩缓存结果的调用被重新引用时也要回到快照。
            const refs = records.get(record.callId);
            if (refs) refs.count++;
            else records.set(record.callId, { call: record, first: at, count: 1 });
            record.positions[at] = position.description;
            positionRevision++;
            position.call = record;
          }
        }
        if (record.action !== instance || record.version !== version) throw new Error(location + "：快照实例或版本不一致");
        if (ancestors.includes(record)) throw new Error(location + "：调用不能等待自身");
        // 先加入等待，再等新关联落盘。否则这期间原等待者离开会误取消共享工作。
        const { state } = record;
        if (state.status === "unconfirmed") throw new UnconfirmedCall(location + "：调用结果待核对，不能重新发起调用");
        if (active.has(record) || state.status === "queued" || state.status === "running") {
          // 先登记需求再开工。求键时尚无父调用，位置本身提出需求；组合子批只报告直接父调用。
          const leave = dispatch?.watch?.({
            callId: record.callId, path, signal, ...(root ? { root } : { root, parentCallId: ancestors.at(-1)?.callId }),
          });
          try {
            const work = join(record, signal, child => execute(record, child));
            if (linked && checkpoint) return (await Promise.all([work, save()]))[0];
            return await work;
          } catch (cause) {
            // 以子项实际结算状态为准，不从业务异常类型、文本或是否曾经 save 推断。
            // 退出当前等待者时，共享子项可能仍在为其他调用执行。这不是子项
            // 受理不明，不能因此永久保留已取消父项的调度票。
            const detached = signal.aborted && active.get(record)?.controller.signal.aborted === false;
            if (!root && !detached && (record.state.status === "running" || record.state.status === "unconfirmed")) {
              const error = new UnconfirmedCall(location + "：子调用结果待核对", { cause });
              if (!ancestors.length) error.keyChild = path.slice(2);
              throw error;
            }
            throw cause;
          } finally {
            leave?.();
          }
        }
        if (state.status === "cancelled") throw new Error(location + "：原调用已取消");
        if (state.status !== "done") throw new Error(location + "：原调用已失败");
        if (linked && checkpoint) await save();
        signal.throwIfAborted();
        return state.result;
      });
      if (binding.resultSchema !== checkedResult) validate(binding, "resultSchema", result, location);
      return structuredClone(result);
    }

    const ids = new Set<string>();
    const requests = tasks.map(task => {
      if ("schedule" in task || "scheduler" in task) throw new Error("任务项不支持 schedule 或 scheduler");
      if (ids.has(task.id)) throw new Error("任务项重复：" + task.id);
      ids.add(task.id);
      if (readOnly) submitted.requireReadOnly(task.action, task.id + " $" + task.action);
      return submitted.reserve([...base, task.id], task.action, asJson(task.input, task.id));
    });
    dispatch?.check(tasks, submitted.frozen, submitted.batchId, submitted.schedule);
    // 首个等待者也可能提前离开。只把它的信号传给 evaluate，不让共享工作的闭包保留它。
    const work = [];
    for (const request of requests) {
      const id = request.path.at(-1)!;
      work.push(evaluate(request, signal, parents, submitted, cli).then(result => ({ id, result })));
    }
    if (!parents.length || work.length === 1) return Promise.all(work);
    // 并行组合里先失败的一项不能覆盖其他项的待确认结果。
    const rows = await Promise.allSettled(work);
    for (const row of rows) {
      if (row.status === "rejected" && row.reason instanceof UnconfirmedCall) throw row.reason;
    }
    return rows.map(row => {
      if (row.status === "rejected") throw row.reason;
      return row.value;
    });
  }

  return {
    run, call, status, drain, faults, restoreStop,
    hasCall: (callId: string) => records.has(callId),
    cleanup(batchId: string) { release(batchId, false); },
    get positionRevision() { return positionRevision; },
    get progressRevision() { return progressRevision; },
    snapshot: () => structuredClone(Array.from(records.values(), entry => entry.call)),
  };
}
