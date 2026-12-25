import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function persistence(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "persistence-cost.ts"), [], signal);
}
export function monitor(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "system-monitor.ts"), [], signal);
}
