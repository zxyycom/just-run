import { join } from "node:path";
import { localRuntime } from "../../packages/runtime/local.ts";
import { nested } from "../../packages/runtime/core/bindings.ts";
import { executeBatch } from "../../packages/runtime/core/entrypoints.ts";
import { readProjectDefinition } from "../project/manifest.ts";
import { object, type Json } from "../../packages/runtime/core/model.ts";
import { loadProjectRequest, projectLoader } from "../project/loader.ts";
import { InvalidActionResult } from "../../packages/runtime/core/runtime.ts";
import { validator } from "../schema/index.ts";
import { settingsActionError } from "./callbacks.ts";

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

export async function callSettingsAction(action: string, input: Json, jrHome: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let project, registry, target, checkInput;
  try {
    project = await readProjectDefinition(join(jrHome, "jr.yaml"));
    signal?.throwIfAborted();
    requireLocal(project.doc.deployment, [action]);
    // 不把实参传给装配器。只装配已获授权的目标，不能带入实参选出的动作。
    registry = await projectLoader(project)(action, null);
    target = registry.get(action);
    if (!target || target.unavailable) throw Error();
    checkInput = validator(target.schema, "回调目标输入", { warnings: false });
    validator(target.resultSchema, "回调目标返回", { warnings: false });
  } catch {
    throw settingsActionError("configuration");
  }
  signal?.throwIfAborted();
  try {
    if (nested(target, input).size) throw Error();
  } catch {
    // 格式错误的调用表达式也拒绝；解析错误可能含实参路径。
    throw settingsActionError("nested-input");
  }
  // Runtime 预检与动作异常目前共用 execute 阶段；先判定实参不匹配以保留错误码。
  try {
    if (checkInput && !checkInput(input)) throw Error();
  } catch {
    throw settingsActionError("target-input");
  }

  let runtime;
  try {
    runtime = localRuntime({ registry, limits: project.limits });
  } catch {
    throw settingsActionError("configuration");
  }
  try {
    return await runtime.call(action, input, { signal });
  } catch (error) {
    if (object(error)) {
      if (error.status === "unconfirmed") throw settingsActionError("unconfirmed");
      if (error.cause instanceof InvalidActionResult) throw settingsActionError("target-result");
    }
    throw settingsActionError("target-failed");
  } finally {
    await runtime.close();
  }
}
