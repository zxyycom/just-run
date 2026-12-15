import { hash } from "node:crypto";
import { asJson, nested, preflight, validate } from "./bindings.ts";
import {
  object, type Binding, type Context, type Dispatch, type Invocation, type Json, type Lease,
  type Registry, type Schedule, type Task,
} from "./model.ts";

type Call = {
  action: string;
  version: string;
  key?: string;
  positions: Record<string, string>;
  progress?: Json;
  origin?: { path: string[]; input: Json };
  state: { status: "running" | "failed" | "cancelled" | "unconfirmed" } | { status: "done"; result: Json };
};

type Position = { description: string; call?: Call };
type Flight = { controller: AbortController; waiters: number; result: Promise<Json> };

function isCall(value: Json): value is Call {
  if (!object(value) || !object(value.positions) || !object(value.state)) return false;
  const { status, result } = value.state;
  const origin = value.origin;
  if (origin !== undefined && (!object(origin) || origin.input === undefined || !Array.isArray(origin.path)
    || !origin.path.every(part => typeof part === "string") || !Object.hasOwn(value.positions, JSON.stringify(origin.path)))) return false;
  return typeof value.action === "string" && typeof value.version === "string"
    && (value.key === undefined || typeof value.key === "string")
    && Object.keys(value.positions).length > 0
    && Object.values(value.positions).every(item => typeof item === "string")
    && (status === "running" || status === "failed" || status === "cancelled" || status === "unconfirmed"
      || (status === "done" && result !== undefined));
}

// 对象成员次序不影响请求身份和插件键，数组次序保留。
function digest(value: Json): string {
  const text = JSON.stringify(value, (_, item: unknown) => object(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]]))
    : item);
  return hash("sha256", text);
}

function bindingFor(registry: Registry, action: string): Binding {
  const binding = registry.get(action);
  if (!binding) throw new Error("$" + action + "：未绑定实例");
  return binding;
}

// 父调用直接命中时也要识别嵌套实例的版本变化。
function describe(registry: Registry, action: string, input: Json, managed: boolean): string {
  const versions = new Map<string, string>();
  function collect(name: string, value: Json): void {
    const binding = bindingFor(registry, name);
    if (!managed && binding.uses !== undefined) throw new Error("$" + name + "：声明 uses 需要调度器");
    versions.set(name, binding.version);
    for (const item of nested(binding, value).values()) collect(item.action, item.input);
  }
  collect(action, input);
  return digest([action, input, Object.fromEntries(versions)]);
}

export function createRuntime(registry: Registry, snapshot: Json = [], dispatch?: Dispatch) {
  const data = asJson(snapshot, "调用快照");
  if (!Array.isArray(data) || !data.every(isCall)) throw new Error("调用快照格式错误");
  const records: Call[] = data;
  const positions = new Map<string, Position>();
  const shared = new Map<string, Call>();
  const active = new Map<string | Call, Flight>();
  for (const record of records) {
    for (const [at, description] of Object.entries(record.positions)) {
      if (positions.has(at)) throw new Error("调用快照位置重复：" + at);
      positions.set(at, { description, call: record });
    }
    if (record.key && record.state.status !== "failed" && record.state.status !== "cancelled") {
      if (shared.has(record.key)) throw new Error("调用快照存在重复的共享键");
      shared.set(record.key, record);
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
        if (--work.waiters === 0) work.controller.abort(signal.reason);
        reject(new Error("已取消等待", { cause: signal.reason }));
      }
      signal.addEventListener("abort", stop, { once: true });
      work.result.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    });
  }

  async function run(tasks: readonly Task[], batchId: string, signal = new AbortController().signal, schedule: Schedule = {}) {
    if (!object(schedule) || "scheduler" in schedule) throw new Error("schedule 需要对象，不能指定 scheduler");
    if (!dispatch && Object.keys(schedule).length) throw new Error("指定 schedule 需要调度器");
    schedule = structuredClone(schedule);
    const frozen = new Map<string, Binding>();
    for (const [name, binding] of registry) {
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
      const description = describe(frozen, action, input, !!dispatch);
      const position = positions.get(at) ?? { description };
      if (position.description !== description) throw new Error(at + "：请求描述或实例版本与原位置不一致");
      return { path, at, action, input, position };
    }

    async function evaluate(
      request: ReturnType<typeof reserve>, parent: AbortSignal, ancestors: Call[], executionPath = request.path,
    ): Promise<Json> {
      const { path, at, action, input, position } = request;
      const binding = bindingFor(frozen, action);
      const { plugin, version } = binding;
      const location = at + " $" + action;
      positions.set(at, position);

      function context(value: Json, signal: AbortSignal, execution?: { record: Call; lease?: Lease }): Context {
        const record = execution?.record;
        const slots = nested(binding, value);
        function managed(): Lease {
          signal.throwIfAborted();
          if (!execution?.lease) throw new Error(location + "：仅调度执行期间可使用 setUsage 和 wait");
          return execution.lease;
        }
        async function access(expression: Json, explicit: boolean, replacement?: Json) {
          signal.throwIfAborted();
          const item = slots.get(expression);
          if (!item) {
            if (!explicit) return expression;
            throw new Error(location + "：call 需要已声明槽位中的调用表达式");
          }
          const target = bindingFor(frozen, item.action);
          const here = location + item.path;
          if ((!explicit || !record || binding.readOnly) && !target.readOnly) {
            throw new Error(here + "：get、求键和只读实例只能调用只读动作");
          }
          const actual = replacement === undefined ? item.input : asJson(replacement, here);
          if (replacement !== undefined) checkInput(here, item.action, actual);
          // 跨位置接续仍按原输入找关联，调度和控制归本次请求。
          const child = reserve([...(record?.origin?.path ?? path), item.path], item.action, actual);
          return evaluate(child, signal, record ? [...ancestors, record] : ancestors, [...executionPath, item.path]);
        }
        return {
          signal,
          get input() { return value; },
          get: value => access(value, false),
          call: (expression, input) => access(expression, true, input),
          setUsage: uses => managed().setUsage(uses),
          async wait() { await managed().wait(); },
          async save(progress) {
            signal.throwIfAborted();
            if (!record || record.state.status !== "running") throw new Error(location + "：此阶段不能保存进度");
            record.progress = asJson(progress, location + " 进度");
            record.origin ??= { path, input };
          },
        };
      }

      async function execute(record: Call, fresh: boolean, signal: AbortSignal): Promise<Json> {
        if (!fresh && (record.progress === undefined || !plugin.resume)) {
          throw new Error(location + "：调用未完成，缺少进度或 resume，须核对后再处理");
        }
        // 同键的另一位置也能接续，槽位始终属于最初执行的输入，进度只交给 resume。
        const origin = record.origin ?? { path, input };
        if (!fresh) {
          checkInput(location, action, origin.input);
          reserve(origin.path, action, origin.input);
        }
        function finish(status: "failed" | "cancelled") {
          record.state = { status };
          if (record.key) shared.delete(record.key);
        }

        async function start(lease?: Lease): Promise<Json> {
          signal.throwIfAborted();
          const execution = { record, lease };
          const ctx = context(structuredClone(origin.input), signal, execution);
          let cancelling: Promise<void> | undefined;
          function stop() {
            if (record.progress === undefined) return finish("cancelled");
            record.state = { status: "unconfirmed" };
            const cancel = plugin.cancel;
            if (!cancel) return;
            const progress = structuredClone(record.progress);
            cancelling = Promise.resolve().then(() => cancel(progress, ctx)).then(() => finish("cancelled"), () => {
              // 取消失败时保留身份和共享键，等待核对。
            });
          }
          signal.addEventListener("abort", stop, { once: true });
          try {
            const output = fresh ? await plugin.default(ctx.input, ctx)
              : await plugin.resume?.(structuredClone(record.progress ?? null), ctx);
            signal.throwIfAborted();
            const result = asJson(output, location + " 结果");
            validate(binding, "resultSchema", result, location);
            record.state = { status: "done", result };
            delete record.origin;
            return result;
          } finally {
            signal.removeEventListener("abort", stop);
            execution.lease = undefined;
            // 等待者可以先退出，但调度器须等插件和已启动的取消操作都收尾才归还占用。
            if (cancelling) await cancelling;
          }
        }

        try {
          signal.throwIfAborted();
          if (!dispatch) return await start();
          const info: Invocation = {
            batchId, id: executionPath[1], path: executionPath, action, binding, schedule, signal,
          };
          return await dispatch.execute(info, start);
        } catch (error) {
          // 包括准入前退出。已保存进度的调用可能已经受理，只允许用原进度接续。
          if (record.state.status === "running" && record.progress === undefined) {
            finish(signal.aborted ? "cancelled" : "failed");
          }
          throw error;
        }
      }

      const result = await join(at, parent, async signal => {
        signal.throwIfAborted();
        let record = position.call;
        let fresh = false;
        if (!record) {
          let key: string | undefined;
          if (plugin.key) {
            const copy = structuredClone(input);
            const value = await plugin.key(copy, context(copy, signal));
            signal.throwIfAborted();
            key = digest([action, version, asJson(value, location + " 查重键")]);
            record = shared.get(key);
          }
          if (!record) {
            record = { action, version, positions: {}, state: { status: "running" } };
            if (key) {
              record.key = key;
              shared.set(key, record);
            }
            records.push(record);
            fresh = true;
          }
          // 取消待核对时只阻止重发，不把新位置永久关联到旧调用。
          if (record.state.status !== "unconfirmed") {
            record.positions[at] = position.description;
            position.call = record;
          }
        }
        if (record.action !== action || record.version !== version) throw new Error(location + "：快照实例或版本不一致");
        if (ancestors.includes(record)) throw new Error(location + "：调用不能等待自身");
        switch (record.state.status) {
          case "done":
            validate(binding, "resultSchema", record.state.result, location);
            return record.state.result;
          case "failed": throw new Error(location + "：原调用已失败");
          case "cancelled": throw new Error(location + "：原调用已取消");
          case "unconfirmed": throw new Error(location + "：取消结果待核对，不能重新发起调用");
          case "running": return join(record, signal, child => execute(record, fresh, child));
        }
      });
      return structuredClone(result);
    }

    const ids = new Set<string>();
    const requests = tasks.map(task => {
      if ("schedule" in task || "scheduler" in task) throw new Error("任务项不支持 schedule 或 scheduler");
      if (ids.has(task.id)) throw new Error("任务项重复：" + task.id);
      ids.add(task.id);
      return reserve([batchId, task.id], task.action, asJson(task.input, task.id));
    });
    dispatch?.check(tasks, frozen, batchId, schedule);
    return Promise.all(requests.map(async request => ({
      id: request.path[1], result: await evaluate(request, signal, []),
    })));
  }

  return { run, snapshot: (): Json => structuredClone(records) };
}
