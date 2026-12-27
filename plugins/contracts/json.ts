import { hash } from "node:crypto";
import { child, object, plainObject, type Json } from "./values.ts";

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
