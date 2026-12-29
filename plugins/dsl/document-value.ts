import type { Json } from "@just-run/contracts";

// 就地检查刚解析或生成的文档结构。接收外部对象且需要独立副本时用 asJson。
export function documentValue(value: unknown, at = "请求"): Json {
  let remaining = 100_000;
  function check(item: unknown, path: string, depth: number): asserts item is Json {
    if (--remaining < 0 || depth > 100) throw new Error(path + "：结构过大或过深");
    if (item === null || typeof item === "string" || typeof item === "boolean" || Number.isFinite(item)) return;
    if (Array.isArray(item)) {
      if (item.length > remaining) throw new Error(path + "：数组过大");
      for (let i = 0; i < item.length; i++) check(item[i], path + "/" + i, depth + 1);
      return;
    }
    if (typeof item !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
      throw new Error(path + "：需要可保存的 JSON 值");
    }
    for (const [key, child] of Object.entries(item)) {
      check(child, path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1"), depth + 1);
    }
  }
  check(value, at, 0);
  return value;
}
