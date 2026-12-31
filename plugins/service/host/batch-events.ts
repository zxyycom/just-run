import { randomUUID } from "node:crypto";
import { object, plainObject } from "@just-run/contracts/values";
import { validId } from "@just-run/remote/protocol";

export type BatchEvent = {
  sequence: number; cursor: string; kind: "accepted" | "activated" | "settled" | "removed";
  id: string; submissionId: string;
};
export type BatchEventQuery = { after: string; until?: string; limit?: number };
type BatchEventRange = { after: string; cursor: string; items: BatchEvent[] };

// 序号只负责定位，是否为同一段历史须核对完整游标。
export function eventSequence(cursor: unknown) {
  if (typeof cursor !== "string" || !/^(0|[1-9]\d{0,15})\.[a-f0-9]{32}$/.test(cursor)) return;
  const sequence = parseInt(cursor, 10);
  if (Number.isSafeInteger(sequence)) return sequence;
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

export function checkEventQuery(input: BatchEventQuery) {
  if (!plainObject(input) || Object.keys(input).some(key => !["after", "until", "limit"].includes(key))) {
    fail(400, "批次事件查询只接受 after、until 和 limit");
  }
  const { after, until, limit = 50 } = input;
  if (eventSequence(after) === undefined || (until !== undefined && eventSequence(until) === undefined)) {
    fail(400, "批次事件游标格式无效，请核对原位置");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail(400, "limit 分页参数无效，须为 1 至 100");
  return { after, until, limit };
}

// 快照窗口和线上分页共用连续性与字段校验。空区间也必须回到完全相同的起点。
export function validEventRange(value: unknown): value is BatchEventRange {
  if (!object(value) || !Array.isArray(value.items)) return false;
  const start = eventSequence(value.after);
  if (start === undefined) return false;
  let cursor = value.after;
  for (const [i, item] of value.items.entries()) {
    if (!object(item) || Object.keys(item).length !== 5 || !validId(item.id) || !validId(item.submissionId)
      || item.sequence !== start + i + 1 || eventSequence(item.cursor) !== item.sequence
      || (item.kind !== "accepted" && item.kind !== "activated" && item.kind !== "settled" && item.kind !== "removed")) return false;
    cursor = item.cursor;
  }
  return value.cursor === cursor;
}

const batchEventCapacity = 512;

// 同一备份可以在两个地方继续写，甚至再次激活同一原单。每个新边界都要有独立身份。
function position(sequence: number) {
  if (!Number.isSafeInteger(sequence)) throw new Error("批次事件序号已耗尽");
  return sequence + "." + randomUUID().replaceAll("-", "");
}

function empty(): BatchEventRange {
  const cursor = position(0);
  return { after: cursor, cursor, items: [] };
}

type Current = { submissionId: string; active: boolean; settled: boolean };

function follows(prior: BatchEvent, event: BatchEvent) {
  const same = prior.submissionId === event.submissionId;
  switch (prior.kind) {
    case "accepted": return same && (event.kind === "activated" || event.kind === "settled");
    case "activated": return same && event.kind === "settled";
    case "settled": return same && event.kind === "removed";
    case "removed": return event.kind === "accepted";
  }
}

export function restoreBatchEvents(value: unknown, order: readonly { id: string }[], current: (id: string) => Current | undefined) {
  if (!validEventRange(value) || Object.keys(value).length !== 3
    || value.items.length !== Math.min(batchEventCapacity, eventSequence(value.cursor)!)) {
    throw new Error("批次事件窗口缺失或不连续");
  }
  // 窗口可能从任一阶段开始。只核对窗口内的变化和最后事实，不从日志恢复批次。
  const latest = new Map<string, { event: BatchEvent; active?: boolean; removed?: Set<string> }>();
  const accepted = new Set<string>();
  for (const event of value.items) {
    const prior = latest.get(event.id);
    if (prior && !follows(prior.event, event)) throw new Error("批次事件顺序或接管身份不符");
    // 同号可反复重交。即使只剩移除事件，也能排除这一代身份被后续接管复用。
    let removed = prior?.removed;
    if (event.kind === "accepted") {
      if (removed?.has(event.submissionId)) throw new Error("批次事件复用了已移除的接管身份");
      accepted.add(event.id);
    } else if (event.kind === "removed") {
      removed ??= new Set();
      removed.add(event.submissionId);
      accepted.delete(event.id);
    }
    // 只看到结算时，放行可能已在窗口之外。
    latest.set(event.id, { event, removed, active: event.kind === "settled" ? prior?.active : event.kind === "activated" });
  }
  for (const { event: { id, submissionId, kind }, active } of latest.values()) {
    const batch = current(id);
    if (kind === "removed" ? batch !== undefined
      : !batch || batch.submissionId !== submissionId || batch.settled !== (kind === "settled")
        || active !== undefined && batch.active !== active) {
      throw new Error("批次事件与托管状态不符");
    }
  }
  // 未清理的接管按登记顺序留在批次表末尾。升级或轮转前的存量只能在它们之前。
  let index = order.length - accepted.size;
  for (const id of accepted) {
    if (order[index++]?.id !== id) throw new Error("批次事件缺少接管或与托管顺序不符");
  }
  return value;
}

export function createBatchEvents(saved = empty(), capacity = batchEventCapacity) {
  let committed = saved;
  let staged = saved;
  let sequence = eventSequence(saved.cursor)!;
  let pending: Omit<BatchEvent, "cursor">[] = [];

  // 一次提交可跨多批、产生多条事件。快照交给写队列后不再修改，进度保存沿用同一窗口。
  function snapshot() {
    if (pending.length) {
      // 生成游标也在保存边界内，失败时和其他快照错误一样停发。
      const items = staged.items.concat(pending.map(event => ({ ...event, cursor: position(event.sequence) })));
      const after = items.at(-capacity - 1)?.cursor ?? staged.after;
      staged = { after, cursor: items.at(-1)!.cursor, items: items.slice(-capacity) };
      pending = [];
    }
    return staged;
  }

  function offset(cursor: string) {
    const sequence = eventSequence(cursor);
    if (sequence === undefined) fail(400, "批次事件游标格式无效");
    const index = sequence - eventSequence(committed.after)!;
    const actual = index === 0 ? committed.after : committed.items[index - 1]?.cursor;
    if (actual !== cursor) fail(410, "批次事件历史不连续，请重新取尾并核对现存批次");
    return index;
  }

  return {
    record(kind: BatchEvent["kind"], { id, submissionId }: Pick<BatchEvent, "id" | "submissionId">) {
      pending.push({ sequence: ++sequence, kind, id, submissionId });
      // 大量批次一起接管或结算时，成段丢弃注定被淘汰的记录，留下前沿和最近一窗。
      if (pending.length > 2 * capacity) pending = pending.slice(-capacity - 1);
    },
    snapshot,
    commit(window: BatchEventRange) { committed = window; },
    tail() { return { cursor: committed.cursor }; },
    read(input: BatchEventQuery) {
      const { after, until = committed.cursor, limit } = checkEventQuery(input);
      const start = offset(after);
      const end = offset(until);
      if (end < start) fail(400, "until 不能早于 after");
      const items = committed.items.slice(start, Math.min(end, start + limit)).map(item => ({ ...item }));
      return { after, cursor: items.at(-1)?.cursor ?? after, until, items };
    },
    checkList(at: string) {
      // 增删可能使 offset 指向另一批，即使 total 恰好没变。放行、结算留给基线后的补读。
      for (let i = offset(at); i < committed.items.length; i++) {
        const { kind } = committed.items[i];
        if (kind === "accepted" || kind === "removed") {
          fail(409, "批次列表已变化，请重新取尾并从第一页核对");
        }
      }
    },
  };
}
