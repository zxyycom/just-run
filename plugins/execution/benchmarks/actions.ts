import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function contention(_input: unknown, { signal }: { signal: AbortSignal }) {
  return runScenario(join(import.meta.dirname, "quota-contention.ts"), [], signal);
}

export function rejectBuild(): never {
  throw new Error("额度争用测量依赖同仓执行器和调度源码，不能独立构建。请在 JR 仓库根目录运行 bun run just-run measure-execution");
}
