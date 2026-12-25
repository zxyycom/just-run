import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function contention(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "quota-contention.ts"), [], signal);
}
