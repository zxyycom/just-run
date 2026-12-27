import type { MissingOptionalPackage, Plugin } from "./model.ts";
import { object } from "./values.ts";

export function checkPlugin(value: unknown, location: string): asserts value is Plugin {
  if (!object(value) || typeof value.default !== "function") {
    throw new Error(location + "：插件必须默认导出函数");
  }
  for (const name of ["key", "resume", "cancel"]) {
    const hook = value[name];
    if (hook !== undefined && typeof hook !== "function") {
      throw new Error(location + "：插件的 " + name + " 必须是函数");
    }
  }
}

export class OptionalPackageMissing extends Error {
  constructor(location: string, { alias, package: name }: MissingOptionalPackage) {
    super(location + "：可选依赖 " + alias + "（" + name + "）未安装");
  }
}
