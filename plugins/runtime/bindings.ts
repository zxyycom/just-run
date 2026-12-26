import { asJson } from "@just-run/contracts/json";
import { checkPlugin, readBindingOptions } from "@just-run/contracts/bindings";
import { checkSchemas, schema } from "@just-run/schema";
import {
  checkName, object, type Binding, type Context, type Json, type Plugin, type Quotas,
} from "@just-run/contracts";

export interface Action extends Pick<Binding, "schema" | "resultSchema" | "readOnly" | "uses" | "slots" | "callbacks">,
  Omit<Plugin, "default"> {
  version?: string;
  default(input: Json, context: Context): unknown;
}

export type Actions = Record<string, Action | Action["default"]>;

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

/** @internal */
export function bindPlugins(plugins: Actions, limits?: Quotas) {
  const names = object(plugins) ? Object.keys(plugins) : [];
  if (!names.length) throw new Error("plugins 需要至少一个具名动作");
  const registry = new Map<string, Binding>();
  for (const name of names) registry.set(name, binding(name, plugins[name], limits));
  return registry;
}
