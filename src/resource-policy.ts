import { compileResources } from "../vendor/scheduler-core/src/resources.ts";
import { child, plainObject, readQuotas, type Quotas, type Schedule } from "./model.ts";

function resourceName(value: unknown, path: string) {
  if (typeof value !== "string" || !value || value.trim() !== value) {
    throw new Error(path + "：额度名须为非空字符串且不能带首尾空白");
  }
  return value;
}

// 请求和恢复入口只解析字段；共享池、引用关系与映射权限在绑定调度环境时检查。
export function parseResourcePolicy(value: Record<string, unknown>): Pick<Schedule, "resources" | "map"> {
  const policy: Pick<Schedule, "resources" | "map"> = {};
  if (Object.hasOwn(value, "resources")) {
    const path = "/schedule/resources";
    if (!plainObject(value.resources)) throw new Error(path + "：需要组合资源对象");
    policy.resources = Object.fromEntries(Object.entries(value.resources).map(([key, parts]) => [
      resourceName(key, path), readQuotas(parts, child(path, key), "uses"),
    ]));
  }
  if (Object.hasOwn(value, "map")) {
    const path = "/schedule/map";
    if (!plainObject(value.map)) throw new Error(path + "：需要额度名映射对象");
    policy.map = Object.fromEntries(Object.entries(value.map).map(([key, target]) => [
      resourceName(key, path), resourceName(target, child(path, key)),
    ]));
  }
  return policy;
}

// 文档、直接调用与快照共用字段校验；只有登记批次时才补上默认优先级和上限。
export function readSchedule(value: unknown): Schedule {
  if (!plainObject(value)) throw new Error("/schedule：需要对象");
  for (const key of Object.keys(value)) {
    if (!["limits", "priority", "resources", "map"].includes(key)) throw new Error(child("/schedule", key) + "：未知字段");
  }
  const schedule: Schedule = parseResourcePolicy(value);
  const { limits, priority } = value;
  if (limits !== undefined) schedule.limits = readQuotas(limits, "/schedule/limits", "limits");
  if (priority !== undefined) {
    if (typeof priority !== "number" || !Number.isSafeInteger(priority)) throw new Error("/schedule/priority：需要安全整数");
    schedule.priority = priority;
  }
  return schedule;
}

export function batchPrefix(batchId: string) {
  return "batch-" + Buffer.from(JSON.stringify(batchId)).toString("base64url") + ":";
}

// 托管激活和实际调度共用同一套权限检查。预检不分配批次，也不按当前余量决定绑定是否有效。
export function compileResourceDemand(pools: Quotas, schedule: Schedule) {
  function requirePool(key: string) {
    if (!Object.hasOwn(pools, key)) throw new Error("未知额度：" + key);
  }
  for (const key of Object.keys(schedule.limits ?? {})) requirePool(key);

  // 图内的直接需求与间接需求必须一起换算；未被声明提及的池不可能与图内路径汇合。
  const { resources = {}, map = {} } = schedule;
  const names = new Set(Object.keys(resources));
  for (const parts of Object.values(resources)) {
    for (const key of Object.keys(parts)) names.add(key);
  }
  for (const [key, target] of Object.entries(map)) {
    requirePool(key);
    names.add(key);
    names.add(target);
  }
  const referenced: Quotas = Object.create(null);
  for (const key of names) if (Object.hasOwn(pools, key)) referenced[key] = pools[key];
  const expand = compileResources(referenced, resources, map);
  for (const key of Object.keys(map)) {
    // 正整数线性换算：一份目标至少占一份原池，就同时保留了它的所有下游约束。
    if (!Object.hasOwn(expand({ [key]: 1 }), key)) {
      throw new Error(child("/schedule/map", key) + "：映射不能绕过原共享额度");
    }
  }

  return (logical: Quotas): Quotas => {
    const demand = readQuotas(logical, "uses", "uses");
    let grouped: Quotas | undefined;
    for (const key of Object.keys(demand)) {
      // 别名只能用于组合内部或映射目标，不能授权动作直接申请未声明的共享池。
      requirePool(key);
      if (names.has(key)) (grouped ??= Object.create(null))[key] = demand[key];
    }
    // 每个图内需求都保留原池，用已汇总的实际份数替换逻辑份数。
    return grouped ? { ...demand, ...expand(grouped) } : demand;
  };
}

export function compileResourcePolicy(shared: Quotas, batchId: string, schedule: Schedule) {
  // 调度器复用冻结的池名表；不能逐批用 isFrozen 遍历它。普通可扩展对象先复制。
  const pools = Object.isExtensible(shared) ? readQuotas(shared, "limits", "limits") : shared;
  const demand = compileResourceDemand(pools, schedule);
  const prefix = batchPrefix(batchId);
  const limits: Quotas = Object.freeze(Object.fromEntries(
    Object.entries(schedule.limits ?? {}).map(([key, n]) => [prefix + key, n]),
  ));
  function uses(logical: Quotas): Quotas {
    const result: Quotas = {};
    for (const [key, n] of Object.entries(demand(logical))) {
      result["shared:" + key] = n;
      if (Object.hasOwn(limits, prefix + key)) result[prefix + key] = n;
    }
    return result;
  }

  return { limits, uses };
}
