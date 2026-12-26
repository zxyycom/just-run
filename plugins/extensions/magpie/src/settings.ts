import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createSettings } from "@just-run/settings";
import options from "../options.json" with { type: "json" };

function isLocalAbsolute(path: unknown): path is string {
  if (typeof path !== "string" || path.includes("\0")) return false;
  // Windows 根相对路径取决于当前盘符，UNC 则可能读到远端。
  return process.platform === "win32" ? /^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(path) : isAbsolute(path);
}

async function paths(fields: ("gateway" | "cacheDir")[]) {
  try {
    return (await createSettings(options.settings).resolve(fields)).values;
  } catch {
    throw new Error("Magpie：无法读取 JR Settings，请检查受信设置和环境变量");
  }
}

function localPath(value: unknown, ...fallback: string[]) {
  const path = value ?? join(homedir(), ...fallback);
  if (!isLocalAbsolute(path)) throw new Error("Magpie：gateway 和 cacheDir 必须是本机绝对路径");
  return path;
}

const gateway = (value: unknown) => localPath(value, ".config", "magpie", "gateway.json");

export async function gatewayPath() {
  return gateway((await paths(["gateway"])).gateway);
}

export async function magpiePaths() {
  const values = await paths(["gateway", "cacheDir"]);
  return { gateway: gateway(values.gateway), cacheDir: localPath(values.cacheDir, ".cache", "jr-magpie") };
}
