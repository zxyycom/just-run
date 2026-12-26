import type { Dispatch, LocalRuntime, Quotas } from "@just-run/contracts";
import { createLocalScheduler, localRuntime } from "@just-run/execution/local";
import { bindPlugins, type Actions } from "./bindings.ts";
import optional from "./optional.cts";

export { createDepthGuard, type Action, type Context, type Json, type LocalRuntime, type Quotas, type Runtime } from "./local.ts";
export type { TriggerClock, TriggerRecord } from "@just-run/time/triggers";

export const createEvents: typeof import("@just-run/events/triggers").createEvents =
  (...args) => optional.events().createEvents(...args);
export const scheduleTime: typeof import("@just-run/time/triggers").scheduleTime =
  (...args) => optional.time().scheduleTime(...args);

/** 同一对象才竞争额度；关闭一个使用方不关闭资源池。 */
export interface Resources {
  usage(): Quotas;
  available(): Quotas;
  setLimit(name: string, limit: number): void;
  /** @internal 只用初始表核对声明的名字，准入时以调度器当前容量为准。 */
  readonly initialLimits: Readonly<Quotas>;
  /** @internal 同包各入口独立打包，直接传递能力，不按类或模块身份查表。 */
  readonly scheduler: Dispatch & Pick<ReturnType<typeof createLocalScheduler>, "hold">;
}

export function createResources(limits: Quotas): Resources {
  const scheduler = createLocalScheduler(limits);
  const { usage, available, setLimit } = scheduler;
  return Object.freeze({ scheduler, initialLimits: Object.freeze(available()), usage, available, setLimit });
}

type Options = { plugins: Actions } & (
  | { limits?: Quotas; resources?: never }
  | { resources: Resources; limits?: never }
);

export function createRuntime({ plugins, limits, resources }: Options): LocalRuntime {
  if (resources !== undefined && limits !== undefined) throw new Error("resources 和 limits 不能同时指定");
  if (resources !== undefined && typeof resources?.scheduler?.execute !== "function") {
    throw new TypeError("resources 需要 createResources 返回的对象");
  }
  const registry = bindPlugins(plugins, resources?.initialLimits ?? limits);
  return localRuntime({ registry, limits, scheduler: resources?.scheduler });
}
