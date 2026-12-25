import { hash } from "node:crypto";
import { checksExpression, validate, validator } from "../../../plugins/schema/index.ts";
import { child, isStringArray, object, plainObject, pointerParts, readQuotas,
  type Binding, type Contract, type Json, type MissingOptionalPackage, type Plugin, type Quotas, type Task,
  type UnverifiedCallback,
} from "./model.ts";

export { checkSchemas, validate } from "../../../plugins/schema/index.ts";

// 拷贝请求、插件结果与快照，拒绝 JSON 序列化会悄悄丢失的值。
export function asJson(value: unknown, location: string): Json {
  let remaining = 100_000;
  function copy(item: unknown, path: string, depth: number): Json {
    if (--remaining < 0 || depth > 100) throw new Error(path + "：结构过大、过深或存在循环");
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (Array.isArray(item)) {
      if (item.length > remaining) throw new Error(path + "：数组过大");
      return Array.from(item, (entry, index) => copy(entry, child(path, index), depth + 1));
    }
    if (plainObject(item)) {
      return Object.fromEntries(Object.entries(item).map(([name, entry]) =>
        [name, copy(entry, child(path, name), depth + 1)]));
    }
    throw new Error(path + "：需要可保存的 JSON 值");
  }
  return copy(value, location, 0);
}

// 请求、查重键和冻结绑定按同一规则计算摘要：忽略对象成员次序，保留数组次序。
export function digest(value: unknown): string {
  const canonical = JSON.stringify(value, (_, item: unknown) => object(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]]))
    : item);
  return hash("sha256", canonical);
}

export function slotsOf(binding: Pick<Binding, "slots" | "callbacks"> | undefined): readonly string[] {
  const slots = binding?.slots ?? [];
  return binding?.callbacks ? [...new Set([...slots, ...Object.keys(binding.callbacks)])] : slots;
}

export function checkSlot(pointer: string, at: string) {
  if (!pointer.startsWith("/") || /~(?![01])/.test(pointer)) throw new Error(at + "：无效的调用槽：" + pointer);
}

export function checkName(name: unknown, location: string): asserts name is string {
  if (typeof name !== "string" || !name || name.trim() !== name || name.startsWith("$") || name === "ref" || name === "merge") {
    throw new Error(location + "：实例名不能留空、带首尾空白、以 $ 开头或使用保留名 ref、merge");
  }
}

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

export function inputPaths(value: unknown, at: string) {
  if (!isStringArray(value)) throw new Error(at + "：需要 JSON Pointer 字符串数组");
  for (const path of value) checkSlot(path, at);
  return value.slice();
}

// 清单可解析外置 Schema，代码装配只能接收内联值。其余绑定规则及回调契约相同。
export function readBindingOptions(spec: Record<string, unknown>, {
  at, limits, fallback = "local", readSchema,
}: {
  at: string; limits?: Quotas; fallback?: string;
  readSchema(value: unknown, location: string): Contract["schema"];
}): Omit<Binding, "plugin"> {
  const { version = fallback, readOnly } = spec;
  if (typeof version !== "string" || !version.trim()) throw new Error(at + ".version：需要非空字符串");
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

type Expression = { path: string; action: string; input: Json; callback?: Contract };

// 仅在声明的槽内识别调用。把表达式对象留给插件，真正访问时再由宿主求值。
export function nested(binding: Pick<Binding, "slots" | "callbacks">, input: Json): Map<Json, Expression> {
  const calls = new Map<Json, Expression>();
  function visit(value: Json, path: string, parts: string[], offset: number, callback?: Contract): void {
    if (offset === parts.length) {
      const keys = object(value) ? Object.keys(value) : [];
      const op = keys.find(name => name.startsWith("$"));
      if (!op && !callback) return;
      if (!object(value) || !op || keys.length !== 1 || op === "$" || op === "$ref" || op === "$merge") {
        throw new Error(path + "：调用必须是单键 $实例名 对象");
      }
      const input = value[op];
      if (callback && (!object(input) || Object.keys(input).length)) {
        throw new Error(path + "：回调必须使用空对象 {} 占位");
      }
      if (calls.get(value)?.callback) {
        if (callback) throw new Error(path + "：匹配了多个回调声明");
        return;
      }
      calls.set(value, { path, action: op.slice(1), input, callback });
      return;
    }
    const part = parts[offset];
    if (Array.isArray(value)) {
      if (part === "*") value.forEach((v, i) => visit(v, child(path, i), parts, offset + 1, callback));
      else if (/^(0|[1-9]\d*)$/.test(part) && Object.hasOwn(value, part)) {
        visit(value[Number(part)], child(path, part), parts, offset + 1, callback);
      }
    } else if (typeof value === "object" && value !== null && Object.hasOwn(value, part)) {
      visit(value[part], child(path, part), parts, offset + 1, callback);
    }
  }
  for (const slot of slotsOf(binding)) {
    checkSlot(slot, "slots");
    visit(input, "", pointerParts(slot), 0, binding.callbacks?.[slot]);
  }
  return calls;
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
