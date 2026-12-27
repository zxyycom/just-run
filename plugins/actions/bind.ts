import type { Binding } from "@just-run/contracts";
import { checkPlugin } from "@just-run/contracts/plugin";
import { object } from "@just-run/contracts/values";

// 默认导出沿用模块的 key、resume、cancel；具名函数不继承其他导出的钩子。
export function bindModule(
  namespace: unknown, { path, member = "default" }: { path: string; member?: string },
  at: string, options: Omit<Binding, "plugin">,
): Binding {
  let plugin = namespace;
  if (member !== "default") {
    if (!object(namespace) || typeof namespace[member] !== "function") {
      throw new Error(at + "：" + path + " 未导出函数 " + member);
    }
    plugin = { default: namespace[member] };
  }
  checkPlugin(plugin, at + " " + path);
  return { ...options, plugin };
}
