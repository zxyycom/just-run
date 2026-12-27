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
