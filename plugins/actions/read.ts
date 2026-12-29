import type { Json } from "@just-run/contracts";
import { actionFields, selectAction, type ActionDeclarations } from "./declarations.ts";

export { actionFields, bindingOptions, checkReleaseActions, parseAction, type ActionDeclarations } from "./declarations.ts";

export async function readActions(file: string, raw?: Json): Promise<ActionDeclarations> {
  return (await actionFields(file, raw)).declarations;
}

export function findAction(declarations: ActionDeclarations, name: string) {
  const action = selectAction(declarations, name, true);
  if (action) return { name, module: action.module, spec: action.spec, ...action.options };
}
