import { isDeviceName } from "@just-run/paths";
import { text } from "@just-run/contracts/values";

export function packageName(raw: unknown, at: string): string {
  const value = text(raw, at);
  if (value.length > 214 || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/.test(value)
    || value.split("/").some(part => part.endsWith(".") || isDeviceName(part))) {
    throw new Error(at + "：需要包名或 @作用域/包名，不能包含路径或版本");
  }
  return value;
}
