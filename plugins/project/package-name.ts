import { isDeviceName } from "../paths/index.ts";

export function packageName(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(at + "：需要非空字符串");
  if (value.length > 214 || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/.test(value)
    || value.split("/").some(part => part.endsWith(".") || isDeviceName(part))) {
    throw new Error(at + "：需要包名或 @作用域/包名，不能包含路径或版本");
  }
  return value;
}
