import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function entrypoints(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "entrypoints-cost.ts"), [], signal);
}
export function handoff(input: { cost?: boolean }, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "handoff-cost.ts"), input.cost ? ["--cost"] : [], signal);
}

export function rejectBuild(): never {
  throw new Error("运行库测量依赖同仓运行库源码，不能独立构建。请在 JR 仓库根目录运行 bun run just-run measure-runtime");
}
