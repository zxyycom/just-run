import { compose, type Binding, type Context, type Json, type Task } from "../../src/model.ts";
import { createRuntime } from "../../src/runtime.ts";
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

export async function runFixed(task: Task, value: Json, registry: Map<string, Binding>, ctx?: Context, prefix = "") {
  const snapshot = structuredClone(value);
  registry.set("input", { version: "local", readOnly: true, plugin: { default: () => snapshot } });
  const run = ctx?.[compose];
  const [row] = run ? await run([task], registry, undefined, prefix) : await createRuntime(registry).run([task], task.action);
  return row.result;
}
