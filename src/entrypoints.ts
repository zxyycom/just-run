import { randomUUID } from "node:crypto";
import type { Service } from "../packages/runtime/service.ts";
import { asJson, checkName, nested, preflight, validate } from "./bindings.ts";
import { text } from "./config.ts";
import type { ProjectDefinition } from "./manifest.ts";
import { object, type Binding, type Json, type Load, type Quotas, type Registry, type Schedule, type Task } from "./model.ts";
import { createRuntime } from "./runtime.ts";

type Batch = {
  registry: Registry; limits?: Quotas; load?: Load;
  request: { tasks: Task[]; schedule?: Schedule };
};

// 无额度、无策略时保留轻量执行路径。即使根项没有 uses，子调用和动态申请仍需项目的池。
export async function localDispatch(limits?: Quotas, schedule?: Schedule) {
  if (!limits && !schedule) return;
  const { createScheduler } = await import("./scheduler.ts");
  return createScheduler(limits ?? {});
}

// 父项持有子项所需的额度时，单项都没超限，但进程可能只剩无法兑现的等待。
export async function finish<T>(work: Promise<T>, dispatch?: Awaited<ReturnType<typeof localDispatch>>): Promise<T> {
  if (!dispatch) return work;
  const idle = Promise.withResolvers<never>();
  function beforeExit() {
    const blocked = dispatch?.inspect().find(item => item.reasons.length);
    if (!blocked) return idle.reject(new Error("本地执行未完成，已无可推进的工作"));
    const { name, used, amount, limit } = blocked.reasons[0];
    idle.reject(new Error(blocked.id + " $" + blocked.action + "：初始额度不足，" + name +
      " 需要 " + amount + "，已用 " + used + "，上限 " + limit + "，请检查父调用是否已让出额度"));
  }
  process.once("beforeExit", beforeExit);
  try {
    return await Promise.race([work, idle.promise]);
  } finally {
    process.off("beforeExit", beforeExit);
  }
}

export function executeBatch(batch: Batch): Promise<{ id: string; result: Json }[]>;
export function executeBatch(batch: Batch, preview: boolean): Promise<Task[] | { id: string; result: Json }[]>;
export async function executeBatch({ registry, limits, load, request: { tasks, schedule } }: Batch, preview = false) {
  const dispatch = await localDispatch(limits, schedule);
  const batchId = randomUUID();
  if (preview) {
    preflight(tasks, registry);
    dispatch?.check(tasks, registry, batchId, schedule ?? {});
    return tasks;
  }
  const runtime = createRuntime(registry, [], dispatch);
  const controller = new AbortController();
  try {
    return await finish(runtime.run(tasks, batchId, controller.signal, schedule, registry, load), dispatch);
  } catch (error) {
    // 调用方返回后即可释放回执锁，失败时也要等同批动作完成收尾。
    controller.abort(error);
    await runtime.drain();
    throw error;
  }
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
  let closed = false;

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

  function connect(instance: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (closed) throw new Error(at + "：环境已关闭");
    const prior = connections.get(instance);
    if (prior) return prior;
    const pending = import("../packages/runtime/service.ts").then(({ connectService }) => connectService({ instance }))
      .catch((cause: unknown) => {
        connections.delete(instance);
        throw new Error(at + "：连接实例 " + instance + " 失败" + (cause instanceof Error ? "：" + cause.message : ""), { cause });
      });
    connections.set(instance, pending);
    return pending;
  }

  // 不跨进程传递本地闭包或重新解释本地槽位；需要组合时将整个组合部署到服务。
  function byValue(binding: Binding, input: Json) {
    if ((binding.slots || binding.callbacks) && nested(binding, input).size) {
      throw new Error(at + "：托管动作不能转交本地槽位调用，请部署整个组合");
    }
  }

  function bind(target: Route, settings: Omit<Binding, "plugin">, location: string): Binding {
    if (target.version !== undefined && target.version !== settings.version) {
      throw new Error(location + "：项目动作版本 " + settings.version + " 与部署版本 " + target.version + " 不符");
    }
    const binding: Binding = {
      ...settings, uses: undefined,
      plugin: {
        async default(input, { signal }) {
          byValue(binding, input);
          return (await connect(target.instance, signal)).call(target.action, input, { signal });
        },
      },
    };
    return binding;
  }

  // 单项程序调用直接保留 ServiceError 与提交号；组合内的动作走上面的插件，继承运行中的上下文。
  async function prepare(load: Load, name: string, input: Json, options: SubmitOptions) {
    options.signal?.throwIfAborted();
    checkName(name, "action");
    const target = route(name);
    if (!target) throw new Error(at + "." + name + "：指定提交号或先取回执需要显式托管绑定");
    const value = asJson(input, "$" + name);
    const registry = await load(name, value);
    preflight([{ id: "default", action: name, input: value, sources: {} }], registry);
    const binding = registry.get(name)!;
    byValue(binding, value);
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

  async function close() {
    closed = true;
    if (!connections.size) return;
    await Promise.allSettled(Array.from(connections.values(), async ready => (await ready).close()));
    connections.clear();
  }

  return { owner, route, bind, submit, call, close };
}
