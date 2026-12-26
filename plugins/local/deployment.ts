import { addAbortListener } from "node:events";
import type { Service } from "@just-run/runtime/service";
import { asJson } from "@just-run/contracts/json";
import { validate } from "@just-run/schema";
import { preflight } from "@just-run/schema/preflight";
import type { ActionSource } from "@just-run/declarations/manifest";
import { checkName, object, text, type Binding, type Json, type Load } from "@just-run/contracts";

type Route = { action: string; instance: string; version?: string };
type SubmitOptions = { id?: string; signal?: AbortSignal };

// 只从所选动作环境读取部署。按项目、按实例共用一次连接；预览与查声明均不触网。
export function deployment(owner: ActionSource) {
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
      pending = import("@just-run/runtime/service").then(({ connectService }) => {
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
