import type { Binding, Contract } from "./model.ts";
import { child, isStringArray, object, pointerParts, type Json } from "./values.ts";

export function slotsOf(binding: Pick<Binding, "slots" | "callbacks"> | undefined): readonly string[] {
  const slots = binding?.slots ?? [];
  return binding?.callbacks ? [...new Set([...slots, ...Object.keys(binding.callbacks)])] : slots;
}

export function checkSlot(pointer: string, at: string) {
  if (!pointer.startsWith("/") || /~(?![01])/.test(pointer)) throw new Error(at + "：无效的调用槽：" + pointer);
}

export function inputPaths(value: unknown, at: string) {
  if (!isStringArray(value)) throw new Error(at + "：需要 JSON Pointer 字符串数组");
  for (const path of value) checkSlot(path, at);
  return value.slice();
}

export type Expression = { path: string; action: string; input: Json; callback?: Contract };

// 仅在声明的槽内识别调用。把表达式对象留给插件，真正访问时再由宿主求值。
export function nested(
  binding: Pick<Binding, "slots" | "callbacks">, input: Json, scope: "all" | "nearest" = "all",
): Map<Json, Expression> {
  const calls = new Map<Json, Expression>();
  const slots = slotsOf(binding);
  type Match = { value: Record<string, Json> | undefined; path: string; op?: string; callback?: Contract };
  // 同一条槽位声明即使含通配符，命中位置也都在同一深度，不会互为父子。
  const mayOverlap = scope === "nearest" && slots.length > 1;
  let pending: { matches: Match[]; paths: Set<string> } | undefined;

  function record(value: Match["value"], path: string, op?: string, callback?: Contract) {
    if (!value || !op || op === "$" || op === "$ref" || op === "$merge") {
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
  }

  function visit(value: Json, path: string, parts: string[], offset: number, callback?: Contract): void {
    if (offset === parts.length) {
      if (!callback && pending?.paths.has(path)) return;
      const target = object(value) ? value : undefined;
      const keys = target && Object.keys(target);
      const key = keys?.find(name => name.startsWith("$"));
      if (!key && !callback) return;
      const op = keys?.length === 1 ? key : undefined;
      if (!mayOverlap) return record(target, path, op, callback);
      pending ??= { matches: [], paths: new Set() };
      pending.paths.add(path);
      pending.matches.push({ value: target, path, op, callback });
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
  for (const slot of slots) {
    checkSlot(slot, "slots");
    visit(input, "", pointerParts(slot), 0, binding.callbacks?.[slot]);
  }
  if (pending) {
    // 通配槽和精确槽可能以任意顺序命中。先按实际路径排除子调用内的位置，再校验表达式。
    for (const { value, path, op, callback } of pending.matches) {
      let parent = path.lastIndexOf("/");
      while (parent > 0 && !pending.paths.has(path.slice(0, parent))) parent = path.lastIndexOf("/", parent - 1);
      if (parent <= 0) record(value, path, op, callback);
    }
  }
  return calls;
}
