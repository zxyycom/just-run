import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import type { Service } from "../packages/runtime/service.ts";
import { asJson, checkName, preflight, preflightWithWarnings, validate } from "./bindings.ts";
import { text } from "./config.ts";
import type { ProjectDefinition } from "./manifest.ts";
import {
  object, type ActionSource, type Binding, type CliContext, type Json, type Load, type Quotas,
  type Registry, type Schedule, type Task, type TaskRelations, type UnverifiedCallback,
} from "./model.ts";
import { createRuntime } from "./runtime.ts";

type Batch = {
  registry: Registry; limits?: Quotas; load?: Load;
  request: { tasks: Task[]; schedule?: Schedule };
};

// 依赖动作也可能带有 uses；缺少项目池时预览和执行都要检查该声明。
function hasDemand(registry: Registry) {
  for (const binding of registry.values()) if (binding.uses !== undefined) return true;
  return false;
}

async function localDispatch(registry: Registry, limits?: Quotas, schedule?: Schedule) {
  if (!limits && !schedule && !hasDemand(registry)) return;
  const { createScheduler } = await import("./scheduler.ts");
  return createScheduler(limits ?? {});
}

// 一次性入口共同持有运行时，失败时先撤销并等待收尾，再让调用方释放连接、暂存文件或回执锁。
async function execute<T>(
  registry: Registry, dispatch: Awaited<ReturnType<typeof localDispatch>>,
  start: (runtime: ReturnType<typeof createRuntime>, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const runtime = createRuntime(registry, [], dispatch);
  const controller = new AbortController();
  try {
    const work = start(runtime, controller.signal);
    if (!dispatch) return await work;
    // 只有调度等待才需要在事件循环耗尽时诊断父子额度互锁。
    const idle = Promise.withResolvers<never>();
    const beforeExit = () => {
      const blocked = dispatch.inspect().find(item => item.reasons.length);
      if (!blocked) return idle.reject(new Error("本地执行未完成，已无可推进的工作"));
      const { name, used, amount, limit } = blocked.reasons[0];
      idle.reject(new Error(blocked.id + " $" + blocked.action + "：初始额度不足，" + name +
        " 需要 " + amount + "，已用 " + used + "，上限 " + limit + "，请检查父调用是否已让出额度"));
    };
    process.once("beforeExit", beforeExit);
    try {
      return await Promise.race([work, idle.promise]);
    } finally {
      process.off("beforeExit", beforeExit);
    }
  } catch (error) {
    // 插件抛出的值不能充当宿主的关停信号。
    controller.abort();
    await runtime.drain();
    throw error;
  }
}

export async function executeAction({ registry, load, limits }: ActionSource, action: string, input: Json, cli?: CliContext) {
  const bindings = registry ?? await load(action, input);
  const dispatch = await localDispatch(bindings, limits);
  return execute(bindings, dispatch, (runtime, signal) => runtime.call(action, input, signal, bindings, { load, cli }));
}

type PreviewTask = Task & TaskRelations & { unverifiedCallbacks?: UnverifiedCallback[] };

export function executeBatch(batch: Batch): Promise<{ id: string; result: Json }[]>;
export function executeBatch(batch: Batch, preview: true): Promise<PreviewTask[]>;
export function executeBatch(batch: Batch, preview: boolean): Promise<PreviewTask[] | { id: string; result: Json }[]>;
export async function executeBatch({ registry, limits, load, request: { tasks, schedule } }: Batch, preview = false) {
  const dispatch = await localDispatch(registry, limits, schedule);
  const batchId = randomUUID();
  if (preview) {
    const { relations, ...policy } = schedule ?? {};
    const rows = tasks.map(task => {
      const unverifiedCallbacks = preflightWithWarnings([task], registry);
      if (!relations && !unverifiedCallbacks) return task;
      const waits = relations && Object.hasOwn(relations, task.id) ? relations[task.id] : undefined;
      return {
        ...task,
        ...(relations && { dependsOn: waits?.dependsOn ?? [], observes: waits?.observes ?? [] }),
        ...(unverifiedCallbacks && { unverifiedCallbacks }),
      };
    });
    dispatch?.check(tasks, registry, batchId, policy);
    return rows;
  }
  return execute(registry, dispatch, (runtime, signal) => runtime.run(tasks, batchId, signal, schedule, registry, load));
}

type Route = { action: string; instance: string; version?: string };
type SubmitOptions = { id?: string; signal?: AbortSignal };

// 只从所选动作环境读取部署。按项目、按实例共用一次连接；预览与查声明均不触网。
export function deployment(owner: ProjectDefinition) {
  const table = owner.doc.deployment;
  const at = owner.file + " deployment";
  if (table !== undefined && !object(table)) throw new Error(at + "：需要按动作名绑定的对象");
  const connections = new Map<string, Promise<Service>>();
  const routes = new Map<string, Route>();
  let closing: Promise<void> | undefined;

  function route(name: string): Route | undefined {
    if (!object(table) || !Object.hasOwn(table, name)) return;
    const prior = routes.get(name);
    if (prior) return prior;
    const value = table[name];
    const here = at + "." + name;
    if (!object(value) || Object.keys(value).some(key => !["action", "instance", "version"].includes(key))) {
      throw new Error(here + "：需要 action 和可选的 instance、version");
    }
    checkName(value.action, here + ".action");
    const target = {
      action: value.action,
      instance: value.instance === undefined ? "default" : text(value.instance, here + ".instance"),
      version: value.version === undefined ? undefined : text(value.version, here + ".version"),
    };
    routes.set(name, target);
    return target;
  }

  async function connect(instance: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (closing) throw new Error(at + "：环境已关闭");
    let pending = connections.get(instance);
    if (!pending) {
      pending = import("../packages/runtime/service.ts").then(({ connectService }) => {
        if (closing) throw new Error("环境已关闭");
        return connectService({ instance });
      }).catch((cause: unknown) => {
        connections.delete(instance);
        throw new Error(at + "：连接实例 " + instance + " 失败" + (cause instanceof Error ? "：" + cause.message : ""), { cause });
      });
      connections.set(instance, pending);
    }
    // 建连由环境共享，取消只解除当前调用的等待。
    if (!signal) return pending;
    const cancelled = Promise.withResolvers<never>();
    using cancellation = addAbortListener(signal, () => cancelled.reject(signal.reason));
    return await Promise.race([pending, cancelled.promise]);
  }

  function requireRoute(name: string) {
    const target = route(name);
    if (!target) throw new Error(at + "." + name + "：指定提交号或先取回执需要显式托管绑定");
    return target;
  }

  function bind(target: Route, settings: Omit<Binding, "plugin">, location: string): Binding & { hosted: true } {
    if (target.version !== undefined && target.version !== settings.version) {
      throw new Error(location + "：项目动作版本 " + settings.version + " 与部署版本 " + target.version + " 不符");
    }
    return {
      ...settings, hosted: true, uses: undefined,
      plugin: {
        async default(input, { signal }) {
          return (await connect(target.instance, signal)).call(target.action, input, { signal });
        },
      },
    };
  }

  // 单项程序调用直接保留 ServiceError 与提交号；组合内的动作走上面的插件，继承运行中的上下文。
  async function prepare(load: Load, name: string, input: Json, options: SubmitOptions) {
    options.signal?.throwIfAborted();
    checkName(name, "action");
    const target = requireRoute(name);
    const value = asJson(input, "$" + name);
    const registry = await load(name, value);
    options.signal?.throwIfAborted();
    preflight([{ id: "default", action: name, input: value, sources: {} }], registry);
    const binding = registry.get(name)!;
    const service = await connect(target.instance, options.signal);
    return { service, action: target.action, value, binding };
  }

  async function submit(load: Load, name: string, input: Json, options: SubmitOptions = {}) {
    const { service, action, value } = await prepare(load, name, input, options);
    return service.submit(action, value, options);
  }

  async function call(load: Load, name: string, input: Json, options: SubmitOptions = {}) {
    const { service, action, value, binding } = await prepare(load, name, input, options);
    const result = await service.call(action, value, options);
    validate(binding, "resultSchema", result, "$" + name + " 结果");
    return result;
  }

  function close() {
    return closing ??= Promise.allSettled(Array.from(connections.values(), async ready => (await ready).close()))
      .then(() => connections.clear());
  }

  return { owner, route, requireRoute, bind, submit, call, close };
}
