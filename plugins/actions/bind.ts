import type { Binding, Plugin } from "@just-run/contracts";
import { checkPlugin } from "@just-run/contracts/plugin";
import { object } from "@just-run/contracts/values";

function isHandler(value: unknown): value is Plugin["default"] {
  return typeof value === "function";
}

// 默认导出沿用模块的 key、resume、cancel；具名函数不继承其他导出的钩子。
export function bindModule(
  namespace: unknown, { path, member = "default" }: { path: string; member?: string },
  at: string, options: Omit<Binding, "plugin">,
): Binding {
  if (member === "default") {
    checkPlugin(namespace, at + " " + path);
    return { ...options, plugin: namespace };
  }
  const run = object(namespace) && Object.hasOwn(namespace, member) ? namespace[member] : undefined;
  if (!isHandler(run)) throw new Error(at + "：" + path + " 未导出函数 " + member);
  return { ...options, plugin: { default: run } };
}
