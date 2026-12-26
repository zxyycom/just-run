import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createSettings } from "@just-run/settings";
import options from "../options.json" with { type: "json" };

function isLocalAbsolute(path: unknown): path is string {
  if (typeof path !== "string" || path.includes("\0")) return false;
  // Windows 根相对路径取决于当前盘符，UNC 则可能读到远端。
  return process.platform === "win32" ? /^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(path) : isAbsolute(path);
}

// 一次查询或发送共用取值实例，是否重算路径由请求的 first / each 决定。
export function magpieSettings() {
  let settings: ReturnType<typeof createSettings> | undefined;
  async function localPath(field: "gateway" | "cacheDir", ...fallback: string[]) {
    let value;
    try {
      settings ??= createSettings(options.settings);
      value = (await settings.resolve(field)).values[field];
    } catch {
      throw new Error("Magpie：无法读取 " + field + "，请检查受信设置、环境变量和全局取值动作");
    }
    const path = value ?? join(homedir(), ...fallback);
    if (!isLocalAbsolute(path)) throw new Error("Magpie：" + field + " 必须是本机绝对路径");
    return path;
  }
  return {
    gateway: () => localPath("gateway", ".config", "magpie", "gateway.json"),
    cacheDir: () => localPath("cacheDir", ".cache", "jr-magpie"),
  };
}
