import { execFile } from "node:child_process";
import { addAbortListener } from "node:events";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { withWorkspace } from "./index.ts";

// 场景自行选择固定源码和参数；环境差量不传递凭据或用户配置。
export async function runScenario(file: string, args: string[] = [], signal?: AbortSignal) {
  if (!isAbsolute(file)) throw new Error("file：需要场景入口的绝对路径");
  return withWorkspace(async ({ directory, env }) => {
    signal?.throwIfAborted();
    const result = promisify(execFile)(process.execPath, ["--", file, ...args], {
      cwd: directory, windowsHide: true, killSignal: "SIGKILL", timeout: 180_000, maxBuffer: 8 * 1024 * 1024,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
    });
    // 不让取消早于子进程退出完成，否则工作区可能在子进程仍写入时被回收。
    using abort = signal && addAbortListener(signal, () => { result.child.kill("SIGKILL"); });
    try {
      return await result;
    } finally {
      signal?.throwIfAborted();
    }
  });
}
