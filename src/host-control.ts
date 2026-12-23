import { plainObject } from "./model.ts";

type Selection = { id: string; executionIds: string[] };
type DirectControl = Selection & { op: "pause" | "resume" | "stop" };
export type Rerun = Selection & { op: "rerun" };
export type ExecutionControl = DirectControl | Rerun;
// 只有受理后的重跑另有输出。保留输入和输出的顺序，源单清理后仍能续查新执行。
export type ControlRecord = DirectControl | (Rerun & { results: string[] });

export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(id);
}

export function isExecutionOp(op: unknown): op is ExecutionControl["op"] {
  return op === "pause" || op === "resume" || op === "stop" || op === "rerun";
}

export function readSelection(value: unknown, field = "executionIds"): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error(field + " 需要非空执行引用数组");
  const ids = Array.from(value, id => {
    if (!validId(id)) throw new Error(field + " 需要有效的执行引用");
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error(field + " 不得重复");
  return ids;
}

export function readControl(value: unknown): ExecutionControl {
  if (!plainObject(value) || Object.keys(value).some(key => !["id", "op", "executionIds"].includes(key))) {
    throw new Error("执行控制需要 id、op 和 executionIds");
  }
  const { id, op } = value;
  if (!validId(id)) throw new Error("操作号格式错误");
  if (!isExecutionOp(op)) throw new Error("不支持的控制动作");
  return { id, op, executionIds: readSelection(value.executionIds) };
}

export function readControls(value: unknown): ControlRecord[] {
  if (!Array.isArray(value)) throw new Error("缺少执行控制记录");
  const seen = new Set<string>();
  return value.map(row => {
    if (!plainObject(row)) throw new Error("执行控制记录无效");
    const { results: output, ...input } = row;
    const control = readControl(input);
    if (seen.has(control.id)) throw new Error("执行控制凭据重复");
    seen.add(control.id);
    if (control.op === "rerun") {
      const results = readSelection(output, "results");
      if (results.length !== control.executionIds.length) throw new Error("重跑结果数与原选择不符");
      return { ...control, results };
    }
    if (output !== undefined) throw new Error("非重跑控制不得创建执行");
    return control;
  });
}
