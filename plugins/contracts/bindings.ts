import { checksExpression, validate, validator } from "./schema.ts";
import { checkSlot, inputPaths, nested, type Expression } from "./slots.ts";
import { child, object, plainObject, pointerParts, readQuotas, text,
  type Binding, type Contract, type Json, type MissingOptionalPackage, type Plugin, type Quotas, type Task,
  type UnverifiedCallback,
} from "./model.ts";

export { asJson, digest } from "./json.ts";
export { checkSlot, inputPaths, nested, slotsOf } from "./slots.ts";
export { checkSchemas, validate } from "./schema.ts";

export function checkPlugin(value: unknown, location: string): asserts value is Plugin {
  if (!object(value) || typeof value.default !== "function") {
    throw new Error(location + "：插件必须默认导出函数");
  }
  for (const name of ["key", "resume", "cancel"]) {
    if (value[name] !== undefined && typeof value[name] !== "function") {
      throw new Error(location + "：插件的 " + name + " 必须是函数");
    }
  }
}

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

function pendingSlots(binding: Contract, calls: Map<Json, Expression>) {
  const paths = new Map<string, string[]>();
  if (binding.schema === undefined) return paths;
  for (const { path, callback } of calls.values()) {
    if (callback) continue;
    const parts = pointerParts(path);
    if (!checksExpression(binding.schema, parts)) paths.set(path, parts);
  }
  return paths;
}

// 只改校验副本。插件可重复取用原表达式，也可以修改已经收到的结果。
export function slotResults(binding: Binding, input: Json, calls: Map<Json, Expression>, location: string) {
  if (binding.schema === undefined || !calls.size) return;
  const pending = pendingSlots(binding, calls);
  if (!pending.size) return;
  const sample = structuredClone(input);
  return (path: string, result: Json) => {
    const parts = pending.get(path);
    if (!parts) return;
    let parent = sample;
    for (const [i, key] of parts.entries()) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) {
        throw new Error(location + path + "：槽位与已取用结果重叠");
      }
      const prior: Json = Array.isArray(parent) ? parent[Number(key)] : parent[key];
      if (i < parts.length - 1) {
        parent = prior;
        continue;
      }
      Reflect.set(parent, key, structuredClone(result));
      pending.delete(path);
      try {
        validate(binding, "schema", sample, location, pending);
      } catch (error) {
        // 插件可捕获失败改取备用槽。拒收的结果不影响下一次取值。
        Reflect.set(parent, key, prior);
        pending.set(path, parts);
        throw error;
      }
    }
  };
}

export class OptionalPackageMissing extends Error {
  constructor(location: string, { alias, package: name }: MissingOptionalPackage) {
    super(location + "：可选依赖 " + alias + "（" + name + "）未安装");
  }
}

type Contracts = ReadonlyMap<string, Omit<Binding, "plugin">>;

export function preflight(
  tasks: readonly Task[], registry: Contracts, reportUnverified?: (warning: UnverifiedCallback) => void,
): void {
  function inspect(task: Task, action: string, input: Json, path: string, callback?: Contract): void {
    const binding = registry.get(action);
    const location = (suffix = "") => task.id + " $" + action + " #" + (task.sources[path + suffix] ?? path + suffix);
    if (!binding) throw new Error(location() + "：未绑定实例");
    if (binding.unavailable) {
      if (!callback) throw new OptionalPackageMissing(location(), binding.unavailable);
      reportUnverified?.({ action, ...binding.unavailable });
    }
    if (reportUnverified) {
      const warnings = binding.previewCallbacks?.();
      if (warnings) for (const warning of warnings) reportUnverified(warning);
    }
    validator(binding.resultSchema, location());
    if (callback) {
      // 占位不是目标的输入；实参及其嵌套调用由 ctx.call 预检。
      validator(callback.schema, location() + " 回调输入");
      validator(callback.resultSchema, location() + " 回调返回");
      validator(binding.schema, location());
      return;
    }
    const calls = nested(binding, input);
    validate(binding, "schema", input, location, pendingSlots(binding, calls));
    for (const call of calls.values()) {
      inspect(task, call.action, call.input, child(path + call.path, "$" + call.action), call.callback);
    }
  }
  for (const task of tasks) inspect(task, task.action, task.input, "");
}

export function preflightWithWarnings(tasks: readonly Task[], registry: Contracts): UnverifiedCallback[] | undefined {
  let warnings: Map<string, UnverifiedCallback> | undefined;
  preflight(tasks, registry, warning => {
    const { action, alias, package: name } = warning;
    (warnings ??= new Map()).set(JSON.stringify([action, alias, name]), warning);
  });
  return warnings && [...warnings.values()];
}
