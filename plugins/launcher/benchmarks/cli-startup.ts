import { execFile } from "node:child_process";
import { addAbortListener } from "node:events";
import { resolve } from "node:path";
import { promisify } from "node:util";

// 每次从项目外启动一个新进程，核对源码入口确实完成了一次自检。
export default async function checkStart(
  { directory, env }: { directory: string; env: Record<string, string> }, { signal }: { signal: AbortSignal },
) {
  signal.throwIfAborted();
  const entry = resolve(import.meta.dirname, "../main.ts");
  const result = promisify(execFile)(process.execPath, [entry, "check"], {
    cwd: directory, windowsHide: true, killSignal: "SIGKILL", timeout: 30_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env, JR_INVOKED_AS: "global-jr" },
  });
  using abort = addAbortListener(signal, () => { result.child.kill("SIGKILL"); });
  const { stdout } = await result.finally(() => signal.throwIfAborted());
  const response: unknown = JSON.parse(stdout);
  if (!response || typeof response !== "object" || !("ok" in response) || response.ok !== true) {
    throw new Error("JR 启动自检未通过");
  }
  return true;
}

export function rejectBuild(): never {
  throw new Error("启动测量依赖同仓的 launcher/main.ts，不能独立构建。请在 JR 仓库根目录运行 bun run just-run measure-startup");
}
