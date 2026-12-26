import type { Json } from "@just-run/contracts";

// 只检查解析器刚生成的树，不像接收调用方对象那样再复制一份。JSON 指数和
// YAML 的 .inf、.nan 都可能解析成无法保存的数值。
export function documentValue(value: unknown): Json {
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
  check(value, "请求", 0);
  return value;
}
