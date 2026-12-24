// 包名和设置标识都会作为路径使用。各平台读写同一份声明时要接受相同的名称。
export function isDeviceName(name: string) {
  return /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(name);
}

export function packageName(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(at + "：需要非空字符串");
  if (value.length > 214 || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/.test(value)
    || value.split("/").some(part => part.endsWith(".") || isDeviceName(part))) {
    throw new Error(at + "：需要包名或 @作用域/包名，不能包含路径或版本");
  }
  return value;
}
