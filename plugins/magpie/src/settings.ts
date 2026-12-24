import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createSettings } from "@just-run/settings";
import options from "../options.json" with { type: "json" };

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
  if (typeof gateway !== "string" || !isAbsolute(gateway) || typeof cacheDir !== "string" || !isAbsolute(cacheDir)) {
    throw new Error("Magpie：gateway 和 cacheDir 必须是本机绝对路径");
  }
  return { gateway, cacheDir };
}
