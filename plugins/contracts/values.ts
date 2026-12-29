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

// 只用于已解析的 JSON 树。指数可能溢出，写回时 JSON.stringify 会把非有限数改成 null。
// 按下标遍历数组，只有失败时才拼出路径；不用递归或 stringify 的 replacer 限制深度。
export function checkJsonNumbers(value: unknown, at: string) {
  type Frame = { array: unknown[]; index: number }
    | { record: Record<string, unknown>; keys: string[]; index: number };
  const stack: Frame[] = [];
  function visit(item: unknown) {
    if (typeof item === "number") {
      if (Number.isFinite(item)) return;
      const path = stack.reduce((path, frame) =>
        child(path, "array" in frame ? frame.index - 1 : frame.keys[frame.index - 1]), at);
      throw new Error(path + "：需要可保存的 JSON 值，不能写入非有限数");
    }
    if (Array.isArray(item)) stack.push({ array: item, index: 0 });
    else if (object(item)) stack.push({ record: item, keys: Object.keys(item), index: 0 });
  }
  visit(value);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const index = frame.index++;
    if (index === ("array" in frame ? frame.array.length : frame.keys.length)) stack.pop();
    else visit("array" in frame ? frame.array[index] : frame.record[frame.keys[index]]);
  }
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
