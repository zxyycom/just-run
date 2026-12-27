import { object } from "@just-run/contracts/values";
import { asJson } from "@just-run/contracts/json";
import { expandTasks, fields, type Slots } from "./task-expansion.ts";

function requestObject(request: unknown) {
  const root = asJson(request, "请求");
  if (!object(root)) throw new Error("请求顶层必须是对象");
  return root;
}

// 发送方只检查请求外层，动作、槽位和引用由选定环境按实际绑定解释。
export function requestRoot(request: unknown) {
  const root = requestObject(request);
  if ("scheduler" in root) throw new Error("/scheduler：本地运行不支持指定调度器");
  fields(root, ["defs", "run", "variants", "tasks", "schedule"], "");
  return root;
}

// 只检查任务，调用方仍转发 requestRoot 确认的完整请求。引用可以取 schedule 中的值。
export function inspectTasks(root: ReturnType<typeof requestRoot>, registry: Slots) {
  return expandTasks(root, registry, false).tasks;
}

// 只展开不带调度要求的请求，不能默默丢掉未经校验的策略。
export function expandUnscheduled(request: unknown, registry: Slots) {
  const root = requestRoot(request);
  if ("schedule" in root) throw new Error("/schedule：请使用 expandRequest 保留本次调度要求");
  const { kind, tasks } = expandTasks(root, registry, false);
  return { kind, tasks, schedule: undefined };
}

// 未选定绑定时，输入可能是不透明数据。沿用补绑首轮的结构和展开预算检查。
export function checkSingleRun(request: unknown): void {
  const root = requestObject(request);
  for (const key of Object.keys(root)) {
    if (key !== "run" && key !== "defs") throw new Error("顶层字段 " + key + " 不允许；只接受单个 run 和可选 defs");
  }
  expandTasks(root, new Map(), true);
}
