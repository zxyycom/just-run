import { schema } from "../../plugins/schema/index.ts";
import { asJson, checkName, checkPlugin, checkSchemas, readBindingOptions } from "../../src/bindings.ts";
import {
  object, type Binding, type Context, type Dispatch, type FaultReason, type Json, type Plugin, type Quotas,
} from "../../src/model.ts";
import { createScheduler } from "../../src/scheduler.ts";
import { localRuntime } from "./local.ts";

export type { Context, Json, Quotas };
export { createDepthGuard } from "../../src/depth.ts";
export { createEvents } from "../../plugins/events/index.ts";
export { scheduleTime } from "../../plugins/time/index.ts";
export type { TriggerClock, TriggerRecord } from "../../vendor/scheduler-core/src/triggers.ts";

export interface Runtime {
  call(name: string, input: Json, options?: { signal?: AbortSignal }): Promise<Json>;
  close(): Promise<void>;
}

export interface LocalRuntime extends Runtime {
  faults: {
    inspect(): { name: string; reason: FaultReason; count: number; stopped: boolean }[];
    restore(name: string): Promise<void>;
  };
}

export interface Action extends Pick<Binding, "schema" | "resultSchema" | "readOnly" | "uses" | "slots" | "callbacks">,
  Omit<Plugin, "default"> {
  version?: string;
  default(input: Json, context: Context): unknown;
}

/** 同一对象才竞争额度；关闭一个使用方不关闭资源池。 */
export interface Resources {
  usage(): Quotas;
  available(): Quotas;
  setLimit(name: string, limit: number): void;
  /** @internal 只用初始表核对声明的名字，准入时以调度器当前容量为准。 */
  readonly initialLimits: Readonly<Quotas>;
  /** @internal 同包各入口独立打包，直接传递能力，不按类或模块身份查表。 */
  readonly scheduler: Dispatch & Pick<ReturnType<typeof createScheduler>, "hold">;
}

export function createResources(limits: Quotas): Resources {
  const scheduler = createScheduler(limits);
  const { usage, available, setLimit } = scheduler;
  return Object.freeze({ scheduler, initialLimits: Object.freeze(available()), usage, available, setLimit });
}

type Options = { plugins: Record<string, Action | Action["default"]> } & (
  | { limits?: Quotas; resources?: never }
  | { resources: Resources; limits?: never }
);

function binding(name: string, entry: Action | Action["default"], limits?: Quotas): Binding {
  const at = "plugins." + name;
  checkName(name, at);
  if (typeof entry === "function") return { version: "local", plugin: { default: entry } };
  checkPlugin(entry, at);
  const { default: run, key, resume, cancel, ...options } = entry;
  for (const field of Object.keys(options)) {
    if (!["version", "schema", "resultSchema", "readOnly", "uses", "slots", "callbacks"].includes(field)) {
      throw new Error(at + "：不支持字段 " + field);
    }
  }
  const settings = readBindingOptions(options, {
    at, limits,
    readSchema(value, location) {
      return value === undefined ? undefined : schema(asJson(value, location), location);
    },
  });
  checkSchemas(settings, at);
  return { ...settings, plugin: { default: run, key, resume, cancel } };
}

export function createRuntime({ plugins, limits, resources }: Options): LocalRuntime {
  const names = object(plugins) ? Object.keys(plugins) : [];
  if (!names.length) throw new Error("plugins 需要至少一个具名动作");
  if (resources !== undefined && limits !== undefined) throw new Error("resources 和 limits 不能同时指定");
  if (resources !== undefined && typeof resources?.scheduler?.execute !== "function") {
    throw new TypeError("resources 需要 createResources 返回的对象");
  }
  const declared = resources?.initialLimits ?? limits;
  const registry = new Map<string, Binding>();
  for (const name of names) registry.set(name, binding(name, plugins[name], declared));
  return localRuntime({ registry, limits, scheduler: resources?.scheduler });
}
