import { readProjectDefinition } from "../../src/manifest.ts";
import { projectLoader } from "../../src/project.ts";
import { localRuntime } from "./local.ts";
import type { LocalRuntime } from "./runtime.ts";

export async function openProject(file: string, options: { version?: string } = {}): Promise<LocalRuntime> {
  const definition = await readProjectDefinition(file);
  return localRuntime({ load: projectLoader(definition, { version: options.version }), limits: definition.limits });
}
