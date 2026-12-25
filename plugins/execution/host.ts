// 调度器及恢复状态只由创建执行环境的宿主加载。
export { createScheduler, checkAdmissionVersion, type QueueReference } from "./scheduling/scheduler.ts";
export { readFaultState, type FaultState } from "./scheduling/faults.ts";
