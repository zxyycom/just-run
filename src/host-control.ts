import { plainObject } from "./model.ts";

export type Control = {
  id: string;
  op: "pause" | "resume" | "stop" | "rerun";
  executionIds: string[];
  // 只有重跑的输出不是原选择。保留二者的顺序，源单清理后仍能续查新执行。
  results?: string[];
};

export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(id);
}

export function isExecutionOp(op: unknown): op is Control["op"] {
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

export function readControl(value: unknown): Control {
  if (!plainObject(value) || Object.keys(value).some(key => !["id", "op", "executionIds"].includes(key))) {
    throw new Error("执行控制需要 id、op 和 executionIds");
  }
  const { id, op } = value;
  if (!validId(id)) throw new Error("操作号格式错误");
  if (!isExecutionOp(op)) throw new Error("不支持的控制动作");
  return { id, op, executionIds: readSelection(value.executionIds) };
}

export function readControls(value: unknown): Control[] {
  if (!Array.isArray(value)) throw new Error("缺少执行控制记录");
  const seen = new Set<string>();
  return value.map(row => {
    if (!plainObject(row)) throw new Error("执行控制记录无效");
    const { results, ...input } = row;
    const control = readControl(input);
    if (seen.has(control.id)) throw new Error("执行控制凭据重复");
    seen.add(control.id);
    if (control.op === "rerun") {
      control.results = readSelection(results, "results");
      if (control.results.length !== control.executionIds.length) throw new Error("重跑结果数与原选择不符");
    } else if (results !== undefined) throw new Error("非重跑控制不得创建执行");
    return control;
  });
}
