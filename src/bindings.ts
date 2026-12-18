import { hash } from "node:crypto";
import { checksExpression, validate, validator } from "../plugins/schema/index.ts";
import { child, object, type Binding, type Contract, type Json, type Registry, type Task } from "./model.ts";

export { checkSchemas, validate } from "../plugins/schema/index.ts";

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
    if (object(item) && [Object.prototype, null].includes(Object.getPrototypeOf(item))) {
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

type Expression = { path: string; action: string; input: Json; callback?: Contract };

function segments(pointer: string) {
  return pointer.slice(1).split("/").map(s => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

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
    visit(input, "", segments(slot), 0, binding.callbacks?.[slot]);
  }
  return calls;
}

function pendingSlots(binding: Binding, calls: Map<Json, Expression>) {
  const paths = new Set<string>();
  for (const call of calls.values()) {
    if (!call.callback && !checksExpression(binding.schema, segments(call.path))) paths.add(call.path);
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
    if (!pending.has(path)) return;
    const parts = segments(path);
    const last = parts.pop()!;
    let parent = sample;
    for (const key of parts) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) {
        throw new Error(location + path + "：槽位与已取用结果重叠");
      }
      parent = Array.isArray(parent) ? parent[Number(key)] : parent[key];
    }
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, last)) {
      throw new Error(location + path + "：槽位与已取用结果重叠");
    }
    const prior = Reflect.get(parent, last);
    Reflect.set(parent, last, structuredClone(result));
    pending.delete(path);
    try {
      validate(binding, "schema", sample, location, pending);
    } catch (error) {
      // 插件可捕获失败改取备用槽。拒收的结果不影响下一次取值。
      Reflect.set(parent, last, prior);
      pending.add(path);
      throw error;
    }
  };
}

export function preflight(tasks: readonly Task[], registry: Registry): void {
  function inspect(task: Task, action: string, input: Json, path: string, callback?: Contract): void {
    const binding = registry.get(action);
    const location = (suffix = "") => task.id + " $" + action + " #" + (task.sources[path + suffix] ?? path + suffix);
    if (!binding) throw new Error(location() + "：未绑定实例");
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
