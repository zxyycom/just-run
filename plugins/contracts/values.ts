export type Json = null | boolean | number | string | Json[] | { [name: string]: Json };

export function child(path: string, name: string | number): string {
  return path + "/" + String(name).replaceAll("~", "~0").replaceAll("/", "~1");
}

// 输入是已校验的 JSON Pointer。只有 URI 片段需要由引用入口先做百分号解码。
export function pointerParts(path: string): string[] {
  return path.split("/").slice(1).map(key => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function plainObject(value: unknown): value is Record<string, unknown> {
  if (!object(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  // every 会跳过稀疏数组中的空位。
  for (const item of value) if (typeof item !== "string") return false;
  return true;
}

export function text(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(at + "：需要非空字符串");
  return value;
}

export function jsonPointer(root: Json, ref: Json, at: string) {
  if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) {
    throw new Error(at + "：$ref 只接受文档内 # JSON Pointer");
  }
  let source: string;
  try {
    source = decodeURIComponent(ref.slice(1));
  } catch {
    throw new Error(at + "：$ref 百分号编码无效");
  }
  if (/~(?![01])/.test(source)) throw new Error(at + "：$ref 仅支持 ~0 和 ~1 转义");
  let value = root;
  for (const key of pointerParts(source)) {
    if (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key) && Object.hasOwn(value, key)) {
      value = value[Number(key)];
    } else if (object(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      throw new Error(at + "：$ref 引用不存在，#" + source);
    }
  }
  return { value, source };
}
