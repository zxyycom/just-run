import { checkSlot, inputPaths } from "./slots.ts";
import { readQuotas, type Binding, type Contract, type Quotas } from "./model.ts";
import { plainObject, text } from "./values.ts";

export { checkPlugin, OptionalPackageMissing } from "./plugin.ts";

// 清单可解析外置 Schema，代码装配只能接收内联值。其余绑定规则及回调契约相同。
export function readBindingOptions(spec: Record<string, unknown>, {
  at, limits, fallback = "local", readSchema,
}: {
  at: string; limits?: Quotas; fallback?: string;
  readSchema(value: unknown, location: string): Contract["schema"];
}): Omit<Binding, "plugin"> {
  const { version: declared = fallback, readOnly } = spec;
  const version = text(declared, at + ".version");
  if (readOnly !== undefined && typeof readOnly !== "boolean") throw new Error(at + ".readOnly：需要布尔值");
  const slots = spec.slots === undefined ? undefined : inputPaths(spec.slots, at + ".slots");
  const opaque = spec.opaque === undefined ? undefined : inputPaths(spec.opaque, at + ".opaque");
  const uses = spec.uses === undefined ? undefined : readQuotas(spec.uses, at + ".uses", "uses");
  for (const key of Object.keys(uses ?? {})) {
    if (!limits || !Object.hasOwn(limits, key)) throw new Error(at + ".uses：共享 limits 未定义额度 " + key);
  }
  function contract(value: Record<string, unknown>, location: string): Contract {
    return {
      schema: readSchema(value.schema, location + ".schema"),
      resultSchema: readSchema(value.resultSchema, location + ".resultSchema"),
    };
  }
  const options = { version, readOnly, slots, opaque, ...contract(spec, at), uses };
  if (spec.callbacks === undefined) return options;
  if (!plainObject(spec.callbacks)) throw new Error(at + ".callbacks：需要以 JSON Pointer 为键的对象");
  const callbacks: Record<string, Contract> = {};
  for (const [pointer, value] of Object.entries(spec.callbacks)) {
    const location = at + ".callbacks " + pointer;
    checkSlot(pointer, at + ".callbacks");
    if (!plainObject(value)) throw new Error(location + "：需要对象");
    for (const key of Object.keys(value)) {
      if (key !== "schema" && key !== "resultSchema") throw new Error(location + "：不支持字段 " + key);
    }
    callbacks[pointer] = contract(value, location);
  }
  return { ...options, callbacks };
}
