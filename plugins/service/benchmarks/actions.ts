import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function persistence(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "persistence-cost.ts"), [], signal);
}
export function monitor(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "system-monitor.ts"), [], signal);
}

export function rejectBuild(): never {
  throw new Error("服务测量依赖同仓服务源码，不能独立构建。请在 JR 仓库根目录运行 bun run just-run measure-service");
}
