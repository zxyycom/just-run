import { join } from "node:path";
import { localRuntime } from "@just-run/execution/local";
import { nested } from "@just-run/contracts/slots";
import { executeBatch, InvalidActionResult } from "@just-run/execution";
import { object, type Json } from "@just-run/contracts";
import { readRoutes, createLoader, prepareLocalRequest } from "@just-run/local/requests";
import { validator } from "@just-run/schema";
import type { CallSettingsAction } from "./callbacks.ts";
import type { RunSettingsRequest } from "./requests.ts";

// 来源固定在受信入口选定的全局项目，不能按请求所在目录重新发现。
function requireLocal(routes: Json | undefined, names: Iterable<string>) {
  if (routes === undefined) return;
  if (!object(routes)) throw Error("全局项目的 deployment 需要动作映射");
  for (const name of names) {
    if (Object.hasOwn(routes, name)) throw Error("设置取值仅支持本地动作：" + name);
  }
}

export const runSettingsRequest: RunSettingsRequest = async (request, jrHome) => {
  const source = await readRoutes(join(jrHome, "jr.yaml"));
  const batch = await prepareLocalRequest(source, request);
  requireLocal(source.doc.deployment, batch.registry.keys());
  if (batch.request.kind !== "run" || batch.request.schedule) throw Error("生成设置需要单个 run");
  const [row] = await executeBatch(batch);
  return row.result;
};

export const callSettingsAction: CallSettingsAction = async (action, input, jrHome, signal) => {
  signal?.throwIfAborted();
  let source, registry, target, checkInput;
  try {
    source = await readRoutes(join(jrHome, "jr.yaml"));
    signal?.throwIfAborted();
    requireLocal(source.doc.deployment, [action]);
    // 不把实参传给装配器。只装配已获授权的目标，不能带入实参选出的动作。
    registry = await createLoader(source)(action, null);
    target = registry.get(action);
    if (!target || target.unavailable) throw Error();
    checkInput = validator(target.schema, "回调目标输入", { warnings: false });
    validator(target.resultSchema, "回调目标返回", { warnings: false });
  } catch {
    return { ok: false, code: "configuration" };
  }
  signal?.throwIfAborted();
  try {
    if (nested(target, input).size) throw Error();
  } catch {
    // 格式错误的调用表达式也拒绝；解析错误可能含实参路径。
    return { ok: false, code: "nested-input" };
  }
  // Runtime 预检与动作异常目前共用 execute 阶段；先判定实参不匹配以保留错误码。
  try {
    if (checkInput && !checkInput(input)) throw Error();
  } catch {
    return { ok: false, code: "target-input" };
  }

  let runtime;
  try {
    runtime = localRuntime({ registry, limits: source.limits });
  } catch {
    return { ok: false, code: "configuration" };
  }
  try {
    return { ok: true, value: await runtime.call(action, input, { signal }) };
  } catch (error) {
    if (object(error)) {
      if (error.status === "unconfirmed") return { ok: false, code: "unconfirmed" };
      if (error.cause instanceof InvalidActionResult) return { ok: false, code: "target-result" };
    }
    return { ok: false, code: "target-failed" };
  } finally {
    await runtime.close();
  }
};
