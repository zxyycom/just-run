import { executeBatch } from "../../src/entrypoints.ts";
import { compose, type Binding, type Context, type Json, type Quotas, type Task } from "../../src/model.ts";
import { launcher } from "../cli/invocation.ts";
import { runCommand as dispatch } from "../cli/tree.ts";

export { runAction } from "../../src/structured.ts";
export { writeTerminal } from "../../src/terminal.ts";
export { readCommandInput } from "../cli/file-input.ts";

export function runCommand(
  name: string, spec: unknown, args: string[], invoke: Parameters<typeof dispatch>[3], readInput?: Parameters<typeof dispatch>[5],
) {
  return dispatch(name, spec, args, invoke, launcher(), readInput);
}

export async function runFixed(
  task: Task, value: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "", limits?: Quotas,
) {
  const snapshot = structuredClone(value);
  registry.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  const run = ctx?.[compose];
  if (ctx && !run && limits) throw new Error("固定组合无法继承父级额度，请改用 openProject()");
  const [row] = run ? await run([task], registry, undefined, prefix)
    : await executeBatch({ registry, limits, request: { tasks: [task] } });
  return row.result;
}
