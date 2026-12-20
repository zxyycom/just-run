import { definition, validateEdges, type Definition } from "../vendor/scheduler-core/src/model.ts";
import { child, isStringArray, plainObject, type Schedule } from "./model.ts";

type Relations = NonNullable<Schedule["relations"]>;
const path = "/schedule/relations";

export function readRelations(value: unknown): Relations {
  if (!plainObject(value)) throw new Error(path + "：需要按等待方项名声明的对象");
  return Object.fromEntries(Object.entries(value).map(([id, fields]) => {
    const at = child(path, id);
    if (!plainObject(fields)) throw new Error(at + "：需要前置关系对象");
    const relation: Relations[string] = {};
    for (const [key, list] of Object.entries(fields)) {
      const location = child(at, key);
      if (key !== "dependsOn" && key !== "observes") throw new Error(location + "：未知字段");
      if (!isStringArray(list)) throw new Error(location + "：需要项名数组");
      relation[key] = [...list];
    }
    return [id, relation];
  }));
}

export function validateRelations(ids: ReadonlySet<string>, relations: Relations): void {
  // 复用展开时的项名集合，查环只需收录声明的等待方和它们引用的前置。
  const graph = new Map<string, Definition>();
  for (const [id, relation] of Object.entries(relations)) {
    const at = child(path, id);
    if (!ids.has(id)) throw new Error(at + "：未知等待方");
    const task = definition({ id, ...relation });
    graph.set(id, task);
    const seen = new Set<string>();
    for (const key of ["dependsOn", "observes"] as const) {
      for (const target of task[key]) {
        if (!ids.has(target)) throw new Error(child(at, key) + "：未知前置项 " + target);
        if (target === id) throw new Error(child(at, key) + "：不能引用自身");
        if (seen.has(target)) throw new Error(child(at, key) + "：前置关系重复或冲突：" + target);
        seen.add(target);
        if (!graph.has(target)) graph.set(target, definition({ id: target }));
      }
    }
  }
  // 按整批新增交给内核迭代查环；两种边共用一次遍历，允许前向引用。
  try {
    validateEdges(graph, new Map(), new Set());
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause;
    throw new Error(path + "：前置关系存在循环：" + cause.message, { cause });
  }
}

export function rejectRelations(schedule: Schedule | undefined, at: string): void {
  if (schedule?.relations !== undefined) {
    throw new Error(at + " 不支持 " + path + "，请在托管批次顶层使用 batch submit");
  }
}
