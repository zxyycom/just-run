import type { Binding, Contract, Task, UnverifiedCallback } from "@just-run/contracts";
import { child, pointerParts, type Json } from "@just-run/contracts/values";
import { OptionalPackageMissing } from "@just-run/contracts/plugin";
import { nested, type Expression } from "@just-run/contracts/slots";
import { checksExpression, validate, validator } from "./schema.ts";

function pendingSlots(binding: Contract, calls: Map<Json, Expression>) {
  const paths = new Map<string, string[]>();
  if (binding.schema === undefined) return paths;
  for (const { path, callback } of calls.values()) {
    if (callback) continue;
    const parts = pointerParts(path);
    if (!checksExpression(binding.schema, parts)) paths.set(path, parts);
  }
  return paths;
}

// 只改校验副本。插件可重复取用原表达式，也可以修改已经收到的结果。
export function slotResults(binding: Binding, input: Json, calls: Map<Json, Expression>, location: string) {
  if (binding.schema === undefined || !calls.size) return;
  const pending = pendingSlots(binding, calls);
  if (!pending.size) return;
  const sample = structuredClone(input);
  return (path: string, result: Json) => {
    const parts = pending.get(path);
    if (!parts) return;
    let parent = sample;
    for (const [i, key] of parts.entries()) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) {
        throw new Error(location + path + "：槽位与已取用结果重叠");
      }
      const prior: Json = Array.isArray(parent) ? parent[Number(key)] : parent[key];
      if (i < parts.length - 1) {
        parent = prior;
        continue;
      }
      Reflect.set(parent, key, structuredClone(result));
      pending.delete(path);
      try {
        validate(binding, "schema", sample, location, pending);
      } catch (error) {
        // 插件可捕获失败改取备用槽。拒收的结果不影响下一次取值。
        Reflect.set(parent, key, prior);
        pending.set(path, parts);
        throw error;
      }
    }
  };
}

type Contracts = ReadonlyMap<string, Omit<Binding, "plugin">>;

export function preflight(
  tasks: readonly Task[], registry: Contracts, reportUnverified?: (warning: UnverifiedCallback) => void,
): void {
  function inspect(task: Task, action: string, input: Json, path: string, callback?: Contract): void {
    const binding = registry.get(action);
    const location = (suffix = "") => task.id + " $" + action + " #" + (task.sources[path + suffix] ?? path + suffix);
    if (!binding) throw new Error(location() + "：未绑定实例");
    if (binding.unavailable) {
      if (!callback) throw new OptionalPackageMissing(location(), binding.unavailable);
      reportUnverified?.({ action, ...binding.unavailable });
    }
    if (reportUnverified) {
      const warnings = binding.previewCallbacks?.();
      if (warnings) for (const warning of warnings) reportUnverified(warning);
    }
    validator(binding.resultSchema, location());
    if (callback) {
      // 占位不是目标的输入；实参及其嵌套调用由 ctx.call 预检。
      validator(callback.schema, location() + " 回调输入");
      validator(callback.resultSchema, location() + " 回调返回");
      validator(binding.schema, location());
      return;
    }
    const calls = nested(binding, input);
    validate(binding, "schema", input, location, pendingSlots(binding, calls));
    for (const call of calls.values()) {
      inspect(task, call.action, call.input, child(path + call.path, "$" + call.action), call.callback);
    }
  }
  for (const task of tasks) inspect(task, task.action, task.input, "");
}

export function preflightWithWarnings(tasks: readonly Task[], registry: Contracts): UnverifiedCallback[] | undefined {
  let warnings: Map<string, UnverifiedCallback> | undefined;
  preflight(tasks, registry, warning => {
    const { action, alias, package: name } = warning;
    (warnings ??= new Map()).set(JSON.stringify([action, alias, name]), warning);
  });
  return warnings && [...warnings.values()];
}
