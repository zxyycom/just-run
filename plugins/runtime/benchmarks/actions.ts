import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function entrypoints(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "entrypoints-cost.ts"), [], signal);
}
export function handoff(input: { cost?: boolean }, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "handoff-cost.ts"), input.cost ? ["--cost"] : [], signal);
}
