import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createSettings } from "@just-run/settings-requests";
import options from "../options.json" with { type: "json" };

function isLocalAbsolute(path: unknown): path is string {
  if (typeof path !== "string" || path.includes("\0")) return false;
  // Windows 根相对路径取决于当前盘符，UNC 则可能读到远端。
  return process.platform === "win32" ? /^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(path) : isAbsolute(path);
}

export async function magpiePaths() {
  const home = homedir();
  let values;
  try {
    ({ values } = await createSettings(options.settings).resolve());
  } catch {
    throw new Error("Magpie：无法读取 JR Settings，请检查受信设置和环境变量");
  }
  const gateway = values.gateway ?? join(home, ".config", "magpie", "gateway.json");
  const cacheDir = values.cacheDir ?? join(home, ".cache", "jr-magpie");
  if (!isLocalAbsolute(gateway) || !isLocalAbsolute(cacheDir)) {
    throw new Error("Magpie：gateway 和 cacheDir 必须是本机绝对路径");
  }
  return { gateway, cacheDir };
}
