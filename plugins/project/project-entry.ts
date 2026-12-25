import { resolve } from "node:path";
import { text } from "../contracts/model.ts";
import { globalDefinition, globalManifest } from "../install/cache.ts";
import { readProjectDefinition, requireProject } from "./manifest.ts";
import { projectExecution } from "./loader.ts";

// 命令的查找位置不决定请求中的动作来源。显式目录不向上搜索，也不借用全局同名动作。
export async function openExecution(source: string | { project?: string; global?: boolean }, version?: string) {
  if (typeof source === "string") return projectExecution(await readProjectDefinition(text(source, "file")), version);
  if (source.global) {
    if (source.project !== undefined) throw new Error("--project 与 --global 互斥");
    const owner = await globalDefinition();
    if (!owner) throw new Error("全局动作环境缺少清单：" + globalManifest());
    return projectExecution(owner, version);
  }
  const file = source.project === undefined ? await requireProject() : resolve(text(source.project, "--project"), "jr.yaml");
  return projectExecution(await readProjectDefinition(file), version);
}
