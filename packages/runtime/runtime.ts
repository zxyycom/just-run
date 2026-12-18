import { schema } from "../../plugins/schema/index.ts";
import { asJson, checkName, checkPlugin, checkSchemas, readBindingOptions } from "../../src/bindings.ts";
import {
  object, type Binding, type Context, type FaultReason, type Json, type Plugin, type Quotas,
} from "../../src/model.ts";
import { localRuntime } from "./local.ts";

export type { Context, Json, Quotas };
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

type Options = { plugins: Record<string, Action | Action["default"]>; limits?: Quotas };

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

export function createRuntime({ plugins, limits }: Options): LocalRuntime {
  if (!object(plugins) || !Object.keys(plugins).length) throw new Error("plugins 需要至少一个具名动作");
  const registry = new Map<string, Binding>();
  for (const [name, entry] of Object.entries(plugins)) registry.set(name, binding(name, entry, limits));
  return localRuntime({ registry, limits });
}
