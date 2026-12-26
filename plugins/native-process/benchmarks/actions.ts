import { join } from "node:path";
import { runScenario } from "@just-run/development-probes/process";

export function media(input: { count?: number }, { signal }: { signal: AbortSignal }) {
  const count = input.count ?? 3;
  if (!Number.isSafeInteger(count) || count < 2) throw new Error("count：需要不小于 2 的安全整数");
  return runScenario(join(import.meta.dirname, "native-media.ts"), [String(count)], signal);
}

export function rejectBuild(): never {
  throw new Error("进程复用测量依赖同仓媒体插件源码，不能独立构建。请在 JR 仓库根目录运行 bun run just-run measure-native-process");
}
