import { resolve } from "node:path";
import { text } from "@just-run/contracts/values";
import { globalManifest } from "@just-run/sources/cache";
import { readGlobal } from "@just-run/declarations/manifest";
import { requireManifest } from "@just-run/sources/dependencies";
import { readRoutes, openActions } from "./requests.ts";

// 命令的查找位置不决定请求中的动作来源。显式目录不向上搜索，也不借用全局同名动作。
export async function openExecution(source: string | { in?: string; global?: boolean }, version?: string) {
  if (typeof source === "string") return openActions(await readRoutes(text(source, "file")), version);
  if (source.global) {
    if (source.in !== undefined) throw new Error("--in 与 --global 互斥");
    const owner = await readGlobal(readRoutes);
    if (!owner) throw new Error("全局动作环境缺少清单：" + globalManifest());
    return openActions(owner, version);
  }
  const file = source.in === undefined ? await requireManifest() : resolve(text(source.in, "--in"), "jr.yaml");
  return openActions(await readRoutes(file), version);
}
