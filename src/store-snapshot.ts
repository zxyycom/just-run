import { hash } from "node:crypto";
import { object } from "./model.ts";

export type Snapshot = { readonly rows: readonly string[]; readonly checksum: string };

// 同一份 JSON 同时用于 v1 摘要、检查点和前后两版比对。不深入解释插件的输入和结果。
// 分行规则属于增量格式：恢复时从检查点按相同规则得到第 0 版行号。
export function prepareSnapshot(data: Record<string, unknown>): Snapshot {
  const rows: string[] = [];
  function fields(value: Record<string, unknown>, prefix: string) {
    rows.push(prefix + "{");
    let comma = "";
    for (const [name, item] of Object.entries(value)) {
      if (item === undefined) continue;
      const label = comma + JSON.stringify(name) + ":";
      comma = ",";
      if (Array.isArray(item)) {
        rows.push(label + "[");
        for (const [index, row] of item.entries()) {
          const separator = index ? "," : "";
          // 大批次结算一项也只改对应的 items 行。
          if (name === "batches" && object(row)) fields(row, separator);
          else rows.push(separator + (JSON.stringify(row) ?? "null"));
        }
        rows.push("]");
      } else if (object(item) && ["catalog", "scheduler", "state", "faults", "triggers", "engine"].includes(name)) {
        fields(item, label);
      } else {
        rows.push(label + JSON.stringify(item));
      }
    }
    rows.push("}");
  }
  fields(data, "");
  return Object.freeze({ rows: Object.freeze(rows), checksum: hash("sha256", rows.join("")) });
}

export function complete(snapshot: Snapshot) {
  return '{"format":1,"data":' + snapshot.rows.join("") + ',"checksum":"' + snapshot.checksum + '"}';
}

// 顺序引用上一版的连续行区间。多个表同时增删时，后续未改的表只移动行号，不重写正文。
type Part = string | [start: number, count: number];

export function changes(before: Snapshot, after: Snapshot) {
  const parts: Part[] = [];
  const old = before.rows;
  const rows = after.rows;
  // 先剥离不变的尾部。单处增删、原位更新都无需给整份历史建行索引。
  let end = rows.length;
  let oldEnd = old.length;
  while (end && oldEnd && rows[end - 1] === old[oldEnd - 1]) {
    end--;
    oldEnd--;
  }
  let positions: Map<string, number> | undefined;
  let cursor = 0;
  for (let i = 0; i < end;) {
    const row = rows[i];
    if (old[cursor] !== row) {
      cursor = i;
      // 连续错位才索引剩余区间。总行数不变也可能同时删旧、补新。
      if (old[i] !== row && i + 1 < end && old[i + 1] !== rows[i + 1]) {
        if (!positions) {
          positions = new Map();
          for (let j = i; j < oldEnd; j++) positions.set(old[j], j);
        }
        cursor = positions.get(row) ?? i;
      }
    }
    if (old[cursor] !== row) {
      parts.push(row);
      i++;
      cursor++;
      continue;
    }
    const start = cursor;
    do {
      i++;
      cursor++;
    } while (i < end && old[cursor] === rows[i]);
    parts.push([start, cursor - start]);
  }
  if (end < rows.length) parts.push([oldEnd, rows.length - end]);
  return parts;
}

export function replay(before: Snapshot, value: unknown): Snapshot {
  if (!object(value) || !Array.isArray(value.parts) || typeof value.checksum !== "string") {
    throw new Error("增量缺少变更行或快照摘要");
  }
  const rows: string[] = [];
  for (const part of value.parts) {
    if (typeof part === "string") {
      rows.push(part);
    } else {
      if (!Array.isArray(part) || part.length !== 2) throw new Error("增量行引用格式错误");
      const [start, count] = part;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count)
        || start < 0 || count < 1 || start + count > before.rows.length) throw new Error("增量行引用越界");
      for (let i = start; i < start + count; i++) rows.push(before.rows[i]);
    }
  }
  return { rows, checksum: value.checksum };
}
