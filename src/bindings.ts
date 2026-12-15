import { hash } from "node:crypto";
import { Ajv } from "ajv";
import { child, object, type Binding, type Json, type Registry, type Task } from "./model.ts";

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

const ajv = new Ajv({ ownProperties: true, addUsedSchema: false });

function validator(schema: Binding["schema"], location: string) {
  if (schema === undefined) return;
  const check = ajv.compile(schema);
  if ("$async" in check) throw new Error(location + "：只接受同步 Schema");
  return check;
}

export function validate(
  binding: Binding, field: "schema" | "resultSchema", value: Json, location: string | ((path: string) => string),
): void {
  const at = typeof location === "string" ? (path: string) => location + path : location;
  const check = validator(binding[field], at(""));
  if (check && !check(value)) {
    const error = check.errors?.[0];
    const path = error?.instancePath ?? "";
    const extra = error?.keyword === "additionalProperties" ? error.params.additionalProperty : undefined;
    const origin = at(typeof extra === "string" ? child(path, extra) : path);
    throw new Error(origin + "：" + field + " 校验失败，" + error?.message);
  }
}

type Expression = { path: string; action: string; input: Json };

// 仅在声明的槽内识别调用。把表达式对象留给插件，真正访问时再由宿主求值。
export function nested(binding: Pick<Binding, "slots">, input: Json): Map<Json, Expression> {
  const calls = new Map<Json, Expression>();
  function visit(value: Json, path: string, parts: string[], offset: number): void {
    if (offset === parts.length) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return;
      const keys = Object.keys(value);
      const op = keys.find(name => name.startsWith("$"));
      if (!op) return;
      if (keys.length !== 1 || op === "$" || op === "$ref" || op === "$merge") {
        throw new Error(path + "：调用必须是单键 $实例名 对象");
      }
      calls.set(value, { path, action: op.slice(1), input: value[op] });
      return;
    }
    const part = parts[offset];
    if (Array.isArray(value)) {
      if (part === "*") value.forEach((v, i) => visit(v, child(path, i), parts, offset + 1));
      else if (/^(0|[1-9]\d*)$/.test(part) && Object.hasOwn(value, part)) {
        visit(value[Number(part)], child(path, part), parts, offset + 1);
      }
    } else if (typeof value === "object" && value !== null && Object.hasOwn(value, part)) {
      visit(value[part], child(path, part), parts, offset + 1);
    }
  }
  for (const slot of binding.slots ?? []) {
    if (!slot.startsWith("/") || /~(?![01])/.test(slot)) throw new Error("无效的调用槽：" + slot);
    visit(input, "", slot.slice(1).split("/").map(s => s.replaceAll("~1", "/").replaceAll("~0", "~")), 0);
  }
  return calls;
}

export function preflight(tasks: readonly Task[], registry: Registry): void {
  function inspect(task: Task, action: string, input: Json, path: string): void {
    const binding = registry.get(action);
    const location = (suffix = "") => task.id + " $" + action + " #" + (task.sources[path + suffix] ?? path + suffix);
    if (!binding) throw new Error(location() + "：未绑定实例");
    validate(binding, "schema", input, location);
    validator(binding.resultSchema, location());
    for (const call of nested(binding, input).values()) {
      inspect(task, call.action, call.input, child(path + call.path, "$" + call.action));
    }
  }
  for (const task of tasks) inspect(task, task.action, task.input, "");
}
