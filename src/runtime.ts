import { randomUUID } from "node:crypto";
import { asJson, digest, nested, preflight, slotResults, validate } from "./bindings.ts";
import { createFaults, type FaultChange, type FaultState } from "./faults.ts";
import {
  compose, isStringArray, object, type Binding, type CallStatus, type Context, type Dispatch, type Invocation, type Json, type Lease,
  type Registry, type Schedule, type Task,
} from "./model.ts";

// 已确认的终态失败仅结束当前调用，嵌套调用抛错不能替父项确认。
class ConfirmedFailure extends Error {
  callId = "";
}

// 只沿未结算的嵌套调用传播，不能把确认失败的子项也当作可接续。
class UnsettledChild extends Error {}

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
type Flight = { controller: AbortController; waiters: number; result: Promise<Json> };

function pathOf(at: string): string[] {
  const path: unknown = JSON.parse(at);
  if (!isStringArray(path) || path.length < 2 || JSON.stringify(path) !== at) {
    throw new Error("调用快照位置错误");
  }
  return path;
}

function isCall(value: Json): value is Call {
  if (!object(value) || !object(value.positions) || !object(value.state)) return false;
  const { status, result } = value.state;
  const origin = value.origin;
  if (origin !== undefined && (!object(origin) || origin.input === undefined || !isStringArray(origin.path)
    || !Object.hasOwn(value.positions, JSON.stringify(origin.path)))) return false;
  if ((status === "queued" || status === "running") && !origin) return false;
  return typeof value.callId === "string" && !!value.callId && typeof value.action === "string" && typeof value.version === "string"
    && (value.key === undefined || typeof value.key === "string")
    && (value.childBatchOf === undefined || typeof value.childBatchOf === "string")
    && Object.keys(value.positions).length > 0
    && isStringArray(Object.values(value.positions))
    && (status === "queued" || status === "running" || status === "failed" || status === "cancelled" || status === "unconfirmed"
      || (status === "done" && result !== undefined));
}

// 保存时每个输入、结果、报告和接续值各自受限，恢复时不能让所有批次共用一份请求预算。
function readCall(value: Json): Call {
  if (!isCall(value)) throw new Error("调用快照格式错误");
  const { callId, action, version, positions, key, origin, report, progress, state } = value;
  const record: Call = {
    callId, action, version, positions: { ...positions },
    state: state.status === "done"
      ? { status: "done", result: asJson(state.result, "调用快照结果") }
      : { status: state.status },
  };
  if (key !== undefined) record.key = key;
  if (value.childBatchOf !== undefined) record.childBatchOf = value.childBatchOf;
  if (origin) record.origin = { path: origin.path.slice(), input: asJson(origin.input, "调用快照输入") };
  if (report !== undefined) record.report = asJson(report, "调用快照进度");
  if (progress !== undefined) record.progress = asJson(progress, "调用快照接续信息");
  return record;
}

function bindingFor(registry: Registry, action: string): Binding {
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
  registry: Registry, snapshot: Json = [], dispatch?: Dispatch,
  checkpoint?: (kind: Change) => Promise<void>, faultState?: FaultState,
) {
  if (!Array.isArray(snapshot)) throw new Error("调用快照格式错误");
  const records = new Map<string, Call>();
  const positions = new Map<string, Position>();
  const shared = new Map<string, Call>();
  const active = new Map<string | Call, Flight>();
  let progressRevision = 0;
  for (const record of snapshot.map(readCall)) {
    if (records.has(record.callId)) throw new Error("调用快照身份重复");
    records.set(record.callId, record);
    for (const [at, description] of Object.entries(record.positions)) {
      if (positions.has(at)) throw new Error("调用快照位置重复：" + at);
      positions.set(at, { batchId: pathOf(at)[0], description, call: record });
    }
    const owner = pathOf(Object.keys(record.positions)[0]);
    if (record.origin && JSON.stringify(record.origin.path) !== JSON.stringify(owner)) throw new Error("调用快照原位置错误");
    dispatch?.recover(record.callId, owner, record.action, record.version, record.state.status);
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

  function cleanup(batchId: string) {
    healthy();
    const owned = new Set([batchId]);
    for (const call of records.values()) if (call.childBatchOf === batchId) owned.add(call.callId);
    // 首位置拥有调用，其他批次仅拥有引用。先检查整组，再同时移除位置和查重索引。
    for (const [at, { batchId: owner, call }] of positions) {
      if (!owned.has(owner)) continue;
      if (active.has(at)) throw new Error(batchId + "：调用还在执行");
      if (!call || Object.keys(call.positions)[0] !== at) continue;
      if (Object.keys(call.positions).some(key => !owned.has(positions.get(key)!.batchId))) {
        throw new Error(batchId + "：调用仍被其他批次引用");
      }
      if (active.has(call) || ["queued", "running", "unconfirmed"].includes(call.state.status)) {
        throw new Error(batchId + "：只能清理终态调用");
      }
    }
    for (const id of owned) if (id !== batchId) dispatch?.disposeBatch?.(id);
    for (const [at, position] of positions) {
      if (!owned.has(position.batchId)) continue;
      positions.delete(at);
      const call = position.call;
      if (!call) continue;
      delete call.positions[at];
      if (Object.keys(call.positions).length) continue;
      records.delete(call.callId);
      if (call.key && shared.get(call.key) === call) shared.delete(call.key);
    }
  }

  // 位置共享异步求键，调用共享实际工作。两层都只在最后一位等待者退出时通知停止。
  function join(id: string | Call, signal: AbortSignal, start: (signal: AbortSignal) => Promise<Json>) {
    signal.throwIfAborted();
    let flight = active.get(id);
    if (!flight) {
      const controller = new AbortController();
      const result = Promise.resolve().then(() => start(controller.signal)).finally(() => active.delete(id));
      flight = { controller, result, waiters: 0 };
      active.set(id, flight);
    }
    const work = flight;
    work.controller.signal.throwIfAborted();
    work.waiters++;
    return new Promise<Json>((resolve, reject) => {
      function stop() {
        if (--work.waiters === 0) {
          // 最后一位用户停止时，等真实结算后再让宿主读取取消结果。
          work.controller.abort(signal.reason);
          if (signal.reason !== "shutdown") return;
        }
        reject(failure ?? new Error("已取消等待", { cause: signal.reason }));
      }
      signal.addEventListener("abort", stop, { once: true });
      work.result.then(resolve, error => reject(failure ?? error))
        .finally(() => signal.removeEventListener("abort", stop));
    });
  }

  function run(
    tasks: readonly Task[], batchId: string, signal = new AbortController().signal,
    schedule: Schedule = {}, bindings: Registry = registry,
  ) {
    return runTasks(tasks, bindings, signal, schedule, [batchId], []);
  }

  async function runTasks(
    tasks: readonly Task[], bindings: Registry, signal: AbortSignal, schedule: Schedule,
    base: string[], parents: Call[], readOnly = false, prefix = "",
  ): Promise<{ id: string; result: Json }[]> {
    const batchId = base[0];
    healthy();
    if (!object(schedule) || "scheduler" in schedule) throw new Error("schedule 需要对象，不能指定 scheduler");
    if (!dispatch && Object.keys(schedule).length) throw new Error("指定 schedule 需要调度器");
    schedule = structuredClone(schedule);
    const frozen = new Map<string, Binding>();
    for (const [name, binding] of bindings) {
      frozen.set(name, {
        ...binding, plugin: { ...binding.plugin }, slots: binding.slots?.slice(), uses: structuredClone(binding.uses),
      });
    }
    preflight(tasks, frozen);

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

    async function evaluate(
      request: ReturnType<typeof reserve>, parent: AbortSignal, ancestors: Call[],
    ): Promise<Json> {
      const { path, at, action, input, position } = request;
      const binding = bindingFor(frozen, action);
      const instance = prefix + action;
      const { plugin, version } = binding;
      const location = at + " $" + instance;
      positions.set(at, position);

      function context(value: Json, signal: AbortSignal, execution?: { record: Call; lease?: Lease }): Context {
        const record = execution?.record;
        const slots = nested(binding, value);
        const checkResult = slotResults(binding, value, slots, location);
        function managed(): Lease {
          healthy();
          signal.throwIfAborted();
          if (!execution?.lease) throw new Error(location + "：仅调度执行期间可使用 setUsage 和 wait");
          return execution.lease;
        }
        async function access(expression: Json, explicit: boolean, replacement?: Json) {
          healthy();
          signal.throwIfAborted();
          const item = slots.get(expression);
          if (!item) {
            if (!explicit) return expression;
            throw new Error(location + "：call 需要已声明槽位中的调用表达式");
          }
          const here = location + item.path;
          if (!explicit || !record || binding.readOnly) requireReadOnly(item.action, here);
          if (item.callback && replacement === undefined) throw new Error(here + "：回调需要通过 call 传入实参");
          const actual = replacement === undefined ? item.input : asJson(replacement, here);
          if (item.callback) validate(item.callback, "schema", actual, here + " 回调输入");
          if (replacement !== undefined) checkInput(here, item.action, actual);
          // 同键跨批续查时，嵌套位置和额度仍归原始调用。
          const child = reserve([...(record?.origin?.path ?? path), item.path], item.action, actual);
          const result = await evaluate(child, signal, record ? [...ancestors, record] : ancestors);
          // 共享的是目标结果；每个调用方都要按自己的槽位声明验收。
          if (item.callback) validate(item.callback, "resultSchema", result, here + " 回调返回");
          else checkResult?.(item.path, result);
          return result;
        }
        return {
          action, signal, faults: faults.access,
          [compose](tasks, local, policy, alias = "") {
            signal.throwIfAborted();
            if (!record?.origin || record.state.status !== "running") throw new Error(location + "：只能在执行期间运行组合");
            // 父批已有批内额度时不能换批绕过上限；冲突的 limits 由调度器按同批规则拒绝。
            let base = record.origin.path;
            let effective = schedule;
            if (policy && Object.keys(policy).length) {
              if (Object.keys(schedule.limits ?? {}).length) {
                effective = { ...schedule, limits: { ...schedule.limits, ...policy.limits } };
              } else {
                record.childBatchOf = ancestors[0]?.origin?.path[0] ?? base[0];
                base = [record.callId];
                effective = { ...schedule, ...policy };
              }
            }
            return runTasks(tasks, local, signal, effective, base,
              [...ancestors, record], binding.readOnly, prefix + alias);
          },
          get input() { return value; },
          get: value => access(value, false),
          checkPermission(expression) {
            healthy();
            signal.throwIfAborted();
            const slot = slots.get(expression);
            if (!slot) throw new Error(location + "：权限检查需要已声明槽位中的调用表达式");
            bindingFor(frozen, slot.action).plugin.default.checkPermission?.();
          },
          call: (expression, input) => access(expression, true, input),
          setUsage(uses) {
            const result = managed().setUsage(uses);
            if (result.ok) progressRevision++;
            return result;
          },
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

      async function execute(record: Call, signal: AbortSignal): Promise<Json> {
        healthy();
        const origin = record.origin!;
        const fresh = record.state.status === "queued";
        const { progress } = record;
        // 固定组合本身不外发，重进同一请求后由每个子调用核对它自己的进度和位置。
        const resume = !fresh && !binding[compose];
        if (resume && (progress == null || !plugin.resume)) {
          record.state = { status: "unconfirmed" };
          await save();
          throw new Error(location + "：调用可能已发，缺少接续身份或 resume，须核对后再处理");
        }
        if (origin.path[0] !== batchId || !fresh) {
          preflight([{ id: origin.path[1], action, input: origin.input, sources: {} }], frozen);
          reserve(origin.path, action, origin.input);
        }

        function finish(status: "failed" | "cancelled") {
          record.state = { status };
          if (record.key) shared.delete(record.key);
        }

        async function start(lease?: Lease): Promise<Json> {
          const execution = { record, lease };
          const ctx = context(structuredClone(origin.input), signal, execution);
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
          try {
            if (signal.aborted) stop();
            signal.throwIfAborted();
            signal.addEventListener("abort", stop, { once: true });
            record.state = { status: "running" };
            if (checkpoint) await save();
            signal.throwIfAborted();
            healthy();
            const output = resume ? await plugin.resume!(structuredClone(progress!), ctx)
              : await plugin.default(ctx.input, ctx);
            signal.throwIfAborted();
            healthy();
            const result = asJson(output, location + " 结果");
            validate(binding, "resultSchema", result, location);
            record.state = { status: "done", result };
            delete record.origin;
            return result;
          } catch (error) {
            const confirmed = error instanceof ConfirmedFailure && error.callId === record.callId;
            unsettledChild = error instanceof UnsettledChild;
            if (unsettledChild) {
              // 冻结组合保留 running，重启后重进原位置。没有接续依据的普通父项不能重发。
              if (!signal.aborted && !binding[compose] && record.progress === undefined) {
                record.state = { status: "unconfirmed" };
              }
            } else if (!signal.aborted && !failure && (record.progress === undefined || confirmed)) finish("failed");
            throw error;
          } finally {
            signal.removeEventListener("abort", stop);
            execution.lease = undefined;
            // 主函数退出且外部取消（如需）成功后才能结算；否则保持待核对。
            if (cancelling && await cancelling && !unsettledChild) finish("cancelled");
            if (checkpoint && !failure) await save();
          }
        }

        if (!dispatch) return start();
        const info: Invocation = {
          callId: record.callId, batchId: origin.path[0], id: origin.path[1], path: origin.path,
          action: instance, binding, schedule, signal, checkpoint: checkpoint && save,
          retain: () => !!failure || ["queued", "running", "unconfirmed"].includes(record.state.status),
        };
        // 和调度器的 stop 在同一次 abort 中更新；快照不能看到“已停票 + 待发调用”。
        function cancelQueued() {
          if (signal.reason !== "shutdown" && record.state.status === "queued") finish("cancelled");
        }
        if (signal.aborted) cancelQueued();
        else signal.addEventListener("abort", cancelQueued, { once: true });
        try {
          return await dispatch.execute(info, start);
        } catch (error) {
          healthy();
          if (checkpoint && record.state.status === "cancelled") await save();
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
            key = digest([instance, version, asJson(value, location + " 查重键"), ...request.scope]);
            record = shared.get(key);
          }
          if (!record) {
            record = {
              callId: randomUUID(), action: instance, version, positions: {}, origin: { path, input }, state: { status: "queued" },
            };
            if (key) {
              record.key = key;
              shared.set(key, record);
            }
            records.set(record.callId, record);
          } else {
            linked = true;
          }
          // 待核对时只阻止重发，不把新位置永久关联到旧调用。
          if (record.state.status !== "unconfirmed") {
            record.positions[at] = position.description;
            position.call = record;
          }
        }
        if (record.action !== instance || record.version !== version) throw new Error(location + "：快照实例或版本不一致");
        if (ancestors.includes(record)) throw new Error(location + "：调用不能等待自身");
        // 先加入等待，再等新关联落盘。否则这期间原等待者离开会误取消共享工作。
        const { state } = record;
        if (state.status === "unconfirmed") throw new UnsettledChild(location + "：调用结果待核对，不能重新发起调用");
        if (active.has(record) || state.status === "queued" || state.status === "running") {
          const result = join(record, signal, child => execute(record, child));
          const leave = record.key && dispatch?.watch?.(record.callId, path, signal);
          const work = leave ? result.finally(leave) : result;
          try {
            if (linked && checkpoint) return (await Promise.all([work, save()]))[0];
            return await work;
          } catch (cause) {
            // 以子项实际结算状态为准，不从业务异常类型、文本或是否曾经 save 推断。
            if (ancestors.length && (record.state.status === "running" || record.state.status === "unconfirmed")) {
              throw new UnsettledChild(location + "：子调用结果待核对", { cause });
            }
            throw cause;
          }
        }
        if (state.status === "cancelled") throw new Error(location + "：原调用已取消");
        if (state.status !== "done") throw new Error(location + "：原调用已失败");
        if (linked && checkpoint) await save();
        signal.throwIfAborted();
        validate(binding, "resultSchema", state.result, location);
        return state.result;
      });
      return structuredClone(result);
    }

    function requireReadOnly(action: string, here: string) {
      if (!bindingFor(frozen, action).readOnly) throw new Error(here + "：get、求键和只读实例只能调用只读动作");
    }

    const ids = new Set<string>();
    const requests = tasks.map(task => {
      if ("schedule" in task || "scheduler" in task) throw new Error("任务项不支持 schedule 或 scheduler");
      if (ids.has(task.id)) throw new Error("任务项重复：" + task.id);
      ids.add(task.id);
      if (readOnly) requireReadOnly(task.action, task.id + " $" + task.action);
      return reserve([...base, task.id], task.action, asJson(task.input, task.id));
    });
    dispatch?.check(tasks, frozen, batchId, schedule);
    const work = requests.map(async request => ({
      id: request.path.at(-1)!, result: await evaluate(request, signal, parents),
    }));
    if (!parents.length || work.length === 1) return Promise.all(work);
    // 并行组合里先失败的一项不能覆盖其他项的待确认结果。
    const rows = await Promise.allSettled(work);
    for (const row of rows) {
      if (row.status === "rejected" && row.reason instanceof UnsettledChild) throw row.reason;
    }
    return rows.map(row => {
      if (row.status === "rejected") throw row.reason;
      return row.value;
    });
  }

  return {
    run, status, cleanup, drain, faults,
    get progressRevision() { return progressRevision; },
    snapshot: () => structuredClone([...records.values()]),
  };
}
