import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

// 每次从项目外启动一个新进程，核对源码入口确实完成了一次自检。
export default async function checkStart({ directory, env }: { directory: string; env: Record<string, string> }) {
  const entry = resolve(import.meta.dirname, "../plugins/launcher/main.ts");
  const { stdout } = await promisify(execFile)(process.execPath, [entry, "check"], {
    cwd: directory, windowsHide: true, timeout: 30_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env, JR_INVOKED_AS: "global-jr" },
  });
  const result: unknown = JSON.parse(stdout);
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
    throw new Error("JR 启动自检未通过");
  }
  return true;
}
