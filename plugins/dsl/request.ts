import type { Schedule, Task } from "@just-run/contracts";
import { object } from "@just-run/contracts/values";
import { readRelations, validateRelations, readSchedule } from "@just-run/execution/policy";
import { expandTasks, type Slots } from "./task-expansion.ts";
import { requestRoot } from "./tasks.ts";

// 只读文本时直接使用 /document；本入口还需要执行层提供调度策略。
export { maxDocumentBytes, parseJson, parseRequest } from "./document.ts";
export { requestRoot };

export function expand(request: unknown, registry: Slots): Task[] {
  const { tasks, schedule } = expandRequest(request, registry);
  if (schedule) throw new Error("/schedule：请使用 expandRequest 保留本次调度要求");
  return tasks;
}

export function expandRequest(request: unknown, registry: Slots, options?: { deferUnknown?: boolean }) {
  return prepareRequest(request, options)(registry);
}

// 补绑只改变槽位解释。固定本次请求的输入、项名和调度要求，首轮即拒绝无效关系。
export function prepareRequest(request: unknown, { deferUnknown = false } = {}) {
  const root = requestRoot(request);
  let schedule: Schedule | undefined;
  if (object(root.schedule) && Object.hasOwn(root.schedule, "relations")) {
    const { relations, ...policy } = root.schedule;
    schedule = { ...readSchedule(policy), relations: readRelations(relations) };
  } else if ("schedule" in root) {
    schedule = readSchedule(root.schedule);
  }
  let unchecked = schedule?.relations;
  return (registry: Slots) => {
    const { ids, ...result } = expandTasks(root, registry, deferUnknown);
    if (unchecked) {
      validateRelations(ids, unchecked);
      unchecked = undefined;
    }
    return { ...result, schedule };
  };
}
