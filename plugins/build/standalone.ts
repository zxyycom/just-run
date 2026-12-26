import type { Binding, Context, Json, Quotas, Task } from "@just-run/contracts";
import { launcher } from "@just-run/cli/invocation";
import { runCommand as dispatch } from "@just-run/cli/tree";

export { execute } from "@just-run/cli";
export { writeTerminal } from "@just-run/cli/output";

export function runCommand(
  name: string, spec: unknown, args: string[], invoke: Parameters<typeof dispatch>[3],
) {
  return dispatch(name, spec, args, invoke, launcher());
}

// 运行时会先整体编译，再由单文件选择导出。纯函数命令不应初始化动作执行器。
export const runAction: typeof import("@just-run/cli/target").runAction = async (...args) => {
  const { runAction } = await import("@just-run/cli/target");
  return runAction(...args);
};

export async function runFixed(
  task: Task, value: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "", limits?: Quotas,
) {
  const snapshot = structuredClone(value);
  registry.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  if (ctx) {
    const contracts = await import("@just-run/contracts");
    const run = ctx[contracts.compose];
    if (run) {
      const [row] = await run([task], registry, undefined, prefix);
      return row.result;
    }
    if (limits) throw new Error("固定组合无法继承父级额度，请改用 openActions()");
  }
  const { executeBatch } = await import("@just-run/execution");
  const [row] = await executeBatch({ registry, limits, request: { tasks: [task] } });
  return row.result;
}
