import { createHash, hash, type Hash } from "node:crypto";
import { object } from "@just-run/contracts/values";

type Prefix = { plans: readonly unknown[]; end: number; digest: Hash };
type EventPrefix = { window: object; end: number; digest: Hash };
export type Snapshot = {
  // 完整快照无事件窗口用 1，带窗口用 3；配套增量检查点分别为 2、4。
  readonly format: 1 | 3;
  readonly rows: readonly string[];
  readonly checksum: string;
  readonly prefix?: Prefix;
  readonly eventPrefix?: EventPrefix;
  readonly admissionVersion?: number;
};

// 未携带调度器的普通快照也使用同一增量格式。是否支持该版本由调度器判断。
export function admissionVersion(data: Record<string, unknown>) {
  const value = object(data.scheduler) ? data.scheduler.admissionVersion : undefined;
  return typeof value === "number" ? value : undefined;
}

// 同一份 JSON 同时用于完整摘要、检查点和前后两版比对。不深入解释插件的输入和结果。
// 分行规则属于增量格式：恢复时从检查点按相同规则得到第 0 版行号。
export function prepareSnapshot(
  data: Record<string, unknown>, previous?: Snapshot, immutableRows?: WeakMap<object, string | null>,
): Snapshot {
  const rows: string[] = [];
  let prefix: Prefix | undefined;
  let eventPrefix: EventPrefix | undefined;
  function fields(value: Record<string, unknown>, separator: string) {
    rows.push(separator + "{");
    let comma = "";
    for (const [name, item] of Object.entries(value)) {
      if (item === undefined) continue;
      const label = comma + JSON.stringify(name) + ":";
      comma = ",";
      if (Array.isArray(item)) {
        // 仅宿主传上一版，保证计划对象不可变。新增、清理或重排时重新构造前缀。
        const plans = rows.length === 1 && name === "plans";
        const prior = previous?.prefix;
        if (plans && previous && prior && item.length === prior.plans.length
          && item.every((plan, i) => plan === prior.plans[i])) {
          for (let i = 1; i < prior.end; i++) rows.push(previous.rows[i]);
          prefix = prior;
          continue;
        }
        rows.push(label + "[");
        const cache = name === "items" ? immutableRows : undefined;
        const eventItems = cache && value === data.batchEvents;
        for (const [index, row] of item.entries()) {
          const separator = index ? "," : "";
          // 大批次结算一项也只改对应的 items 行。
          if (name === "batches" && object(row)) fields(row, separator);
          else {
            // 事件自生成起不变，批次项须由宿主用 null 标记终态。轮转后首行不能沿用原分隔符。
            const saved = cache?.get(row);
            const text = saved ?? JSON.stringify(row) ?? "null";
            if (saved === null || (eventItems && saved === undefined && object(row))) cache?.set(row, text);
            rows.push(separator + text);
          }
        }
        rows.push("]");
        if (plans) prefix = { plans: item.slice(), end: rows.length, digest: createHash("sha256").update(rows.join("")) };
      } else if (value === data && name === "batchEvents" && object(item)) {
        // 窗口紧随可选的关系计划。没有批次变化时沿用不可变前缀，轮转时按事件行求增量。
        const start = prefix?.end ?? 1;
        const prior = previous?.eventPrefix;
        if (rows.length !== start) {
          fields(item, label);
        } else if (previous && prior?.window === item && prefix === previous.prefix) {
          for (let i = start; i < prior.end; i++) rows.push(previous.rows[i]);
          eventPrefix = prior;
        } else {
          const digest = prefix?.digest.copy() ?? createHash("sha256");
          fields(item, label);
          digest.update(rows.slice(prefix?.end ?? 0).join(""));
          eventPrefix = { window: item, end: rows.length, digest };
        }
      } else if (object(item) && ["catalog", "scheduler", "state", "relations", "faults", "triggers", "engine"].includes(name)) {
        fields(item, label);
      } else {
        rows.push(label + JSON.stringify(item));
      }
    }
    rows.push("}");
  }
  fields(data, "");
  const cached = eventPrefix ?? prefix;
  const checksum = cached ? cached.digest.copy().update(rows.slice(cached.end).join("")).digest("hex")
    : hash("sha256", rows.join(""));
  const format = data.batchEvents === undefined ? 1 : 3;
  return Object.freeze({ format, rows: Object.freeze(rows), checksum, prefix, eventPrefix, admissionVersion: admissionVersion(data) });
}

export function complete(snapshot: Snapshot) {
  return '{"format":' + snapshot.format + ',"data":' + snapshot.rows.join("") + ',"checksum":"' + snapshot.checksum + '"}';
}

// 顺序引用上一版的连续行区间。多个表同时增删时，后续未改的表只移动行号，不重写正文。
type Part = string | [start: number, count: number];

export function changes(before: Snapshot, after: Snapshot) {
  const parts: Part[] = [];
  const old = before.rows;
  const rows = after.rows;
  function compare(oldStart: number, start: number, oldLimit = old.length, limit = rows.length) {
    // 先剥离本段不变的尾部。两版的段首可能不同，引用仍用旧版全局行号。
    let end = limit;
    let oldEnd = oldLimit;
    while (end > start && oldEnd > oldStart && rows[end - 1] === old[oldEnd - 1]) {
      end--;
      oldEnd--;
    }
    const prior = (index: number) => index < oldLimit ? old[index] : undefined;
    let positions: Map<string, number> | undefined;
    let cursor = oldStart;
    for (let i = start; i < end;) {
      const row = rows[i];
      if (prior(cursor) !== row) {
        cursor = oldStart + (i - start);
        // 连续错位才索引剩余区间。总行数不变也可能同时删旧、补新。
        if (prior(cursor) !== row && i + 1 < end && prior(cursor + 1) !== rows[i + 1]) {
          if (!positions) {
            positions = new Map();
            for (let j = cursor; j < oldEnd; j++) positions.set(old[j], j);
          }
          cursor = positions.get(row) ?? cursor;
        }
      }
      if (prior(cursor) !== row) {
        parts.push(row);
        i++;
        cursor++;
        continue;
      }
      const from = cursor;
      do {
        i++;
        cursor++;
      } while (i < end && prior(cursor) === rows[i]);
      parts.push([from, cursor - from]);
    }
    if (end < limit) parts.push([oldEnd, limit - end]);
  }
  // 窗口增长或轮转不应让后面的批次结果进入前缀索引。旧格式或增量重放后可能没有分界。
  if (before.eventPrefix && after.eventPrefix && before.eventPrefix !== after.eventPrefix) {
    compare(0, 0, before.eventPrefix.end, after.eventPrefix.end);
    compare(before.eventPrefix.end, after.eventPrefix.end);
  } else compare(0, 0);
  return parts;
}

export function replay(before: Snapshot, value: Record<string, unknown>): Snapshot {
  if (!Array.isArray(value.parts) || typeof value.checksum !== "string") {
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
  return { format: before.format, rows, checksum: value.checksum, admissionVersion: before.admissionVersion };
}
