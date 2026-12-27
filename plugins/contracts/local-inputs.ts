import type { Task } from "./model.ts";
import { inputPaths, nested } from "./slots.ts";
import { child, object, type Json } from "./values.ts";

const sources = ["file", "eagle", "library"] as const;
const sourceKeys = new Set(sources.map(name => "$" + name));

// 初筛只决定是否需要查询槽位。普通数据和被覆盖的模板也可能命中。
export function mayUseLocalInputs(value: Json): boolean {
  if (Array.isArray(value)) return value.some(mayUseLocalInputs);
  if (!object(value)) return false;
  return Object.keys(value).some(key => sourceKeys.has(key) || mayUseLocalInputs(value[key]));
}

// 只有槽表自身损坏才是协议错误。缺少目标绑定或请求无效不属于此类。
export class InvalidSlots extends Error {}

type Declaration = { slots: string[]; opaque?: string[] };

export function readSlots(value: unknown) {
  if (!object(value)) throw new InvalidSlots("调度器未提供调用槽");
  const registry = new Map<string, Declaration>();
  for (const [name, entry] of Object.entries(value)) {
    const at = "调用槽 " + name;
    try {
      if (Array.isArray(entry)) {
        registry.set(name, { slots: inputPaths(entry, at) });
        continue;
      }
      if (!object(entry) || Object.keys(entry).some(key => key !== "slots" && key !== "opaque")) {
        throw new Error(at + "：需要槽位数组或 slots、opaque 声明");
      }
      registry.set(name, { slots: inputPaths(entry.slots, at), opaque: inputPaths(entry.opaque, at + ".opaque") });
    } catch (cause) {
      throw new InvalidSlots(cause instanceof Error ? cause.message : at + " 无效", { cause });
    }
  }
  return registry;
}

type LocalInput = { kind: typeof sources[number]; value: Json; target: Json; location: string };

// 只定位展开后任务中的表达式。根动作即使与来源同名，也要按动作查自己的槽位。
export function visitLocalInputs(
  tasks: readonly Task[], registry: ReadonlyMap<string, Declaration>, visit: (source: LocalInput) => void,
) {
  function walk(action: string, input: Json, at: string) {
    const binding = registry.get(action);
    if (!binding) throw new Error(at + "：服务未绑定该实例，无法确认输入槽位");
    const calls = nested(binding, input);
    const paths = new Set(Array.from(calls.values(), call => call.path));
    for (const [target, call] of calls) {
      // 同时命中短槽和深槽时，调用边界内只按子动作的声明解释，与声明顺序无关。
      let parent = call.path.lastIndexOf("/");
      while (parent > 0 && !paths.has(call.path.slice(0, parent))) parent = call.path.lastIndexOf("/", parent - 1);
      if (parent > 0) continue;
      const location = child(at + call.path, "$" + call.action);
      const kind = sources.find(name => name === call.action);
      if (kind) visit({ kind, value: call.input, target, location });
      else walk(call.action, call.input, location);
    }
  }
  for (const task of tasks) walk(task.action, task.input, task.id + " $" + task.action);
}
