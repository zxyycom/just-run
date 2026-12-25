import { join } from "node:path";
import { executeBatch } from "../../src/entrypoints.ts";
import { readProjectDefinition } from "../../src/manifest.ts";
import { object, type Json } from "../../src/model.ts";
import { loadProjectRequest } from "../../src/project.ts";

// 来源固定在受信入口选定的全局项目，不能按请求所在目录重新发现。
function requireLocal(routes: Json | undefined, names: Iterable<string>) {
  if (routes === undefined) return;
  if (!object(routes)) throw Error("全局项目的 deployment 需要动作映射");
  for (const name of names) {
    if (Object.hasOwn(routes, name)) throw Error("设置取值仅支持本地动作：" + name);
  }
}

export async function runSettingsRequest(request: Record<string, Json>, jrHome: string) {
  const project = await readProjectDefinition(join(jrHome, "jr.yaml"));
  const batch = await loadProjectRequest(project, request);
  requireLocal(project.doc.deployment, batch.registry.keys());
  if (batch.request.kind !== "run" || batch.request.schedule) throw Error("生成设置需要单个 run");
  const [row] = await executeBatch(batch);
  return row.result;
}
