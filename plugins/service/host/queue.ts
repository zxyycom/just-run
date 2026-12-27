import { plainObject } from "@just-run/contracts/values";
import { queueVersion } from "@just-run/remote/protocol";
import { readSelection } from "./control.ts";
import type { QueueReference } from "@just-run/execution/host";

export { queueVersion };

type PauseScope = { batchId: string; submissionId: string; items: string[] };
type HoldScope = { executionIds: string[]; until: string[] };
export type WaitScope = PauseScope | HoldScope;
type Release = { status: "waiting" | "released" };
type Active = { status: "active"; intentDigest: string };
export type Activation =
  | { status: "held" }
  | (Active & { queueRevision?: number; pause?: never; hold?: never })
  | (Active & { queueRevision: number; pause: PauseScope & Release; hold?: never })
  | (Active & { queueRevision: number; hold: HoldScope & Release; pause?: never });

export type HostedReference = QueueReference & { submissionId: string };
type Move = { target: HostedReference } & ({ before: HostedReference } | { after: HostedReference });
type QueueChange = { revision: number } & (
  | { move: Move[]; byRequest: boolean; scope?: WaitScope }
  | { move?: never; byRequest: false; scope: WaitScope }
);

function identifier(value: unknown, field: string) {
  if (typeof value !== "string" || !value || value.trim() !== value) throw new Error(field + " 需要非空标识");
  return value;
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// 同一个范围用于激活请求和重启回接；waiting / released 只能来自宿主保存的记录。
function readPause(value: unknown): PauseScope {
  if (!plainObject(value) || Object.keys(value).some(key => !["batchId", "submissionId", "items"].includes(key))) {
    throw new Error("pause 需要 batchId、submissionId 和 items");
  }
  const batchId = identifier(value.batchId, "pause.batchId");
  const submissionId = identifier(value.submissionId, "pause.submissionId");
  if (!Array.isArray(value.items) || !value.items.length) throw new Error("pause.items 需要非空项名数组");
  const items = Array.from(value.items, id => identifier(id, "pause.items"));
  if (new Set(items).size !== items.length) throw new Error("pause.items 不得重复");
  return { batchId, submissionId, items };
}

export function readHold(value: unknown): HoldScope {
  if (!plainObject(value) || Object.keys(value).some(key => key !== "executionIds" && key !== "until")) {
    throw new Error("hold 需要 executionIds 和 until");
  }
  return { executionIds: readSelection(value.executionIds, "hold.executionIds"), until: readSelection(value.until, "hold.until") };
}

function readReference(value: unknown): HostedReference {
  if (!plainObject(value)) throw new Error("move 需要 inspect 中的 ref");
  const { kind, batchId, submissionId, id, key, ...usage } = value;
  const position = {
    batchId: identifier(batchId, "ref.batchId"), submissionId: identifier(submissionId, "ref.submissionId"),
    id: identifier(id, "ref.id"), key: identifier(key, "ref.key"),
  };
  if (kind === "start" && !Object.keys(usage).length) return { ...position, kind };
  if (kind === "usage" && Object.keys(usage).every(key => key === "run" || key === "requestId")) {
    return { ...position, kind, run: identifier(usage.run, "ref.run"), requestId: identifier(usage.requestId, "ref.requestId") };
  }
  throw new Error("move 需要 inspect 中的完整 ref");
}

export function readQueueChange(input: Record<string, unknown>): QueueChange {
  const { revision, move } = input;
  const byRequest = "queueVersion" in input;
  if (byRequest && (input.queueVersion !== queueVersion || move === undefined)) {
    throw new Error("queueVersion 只接受配合 move 的版本 " + queueVersion);
  }
  if (!isRevision(revision)) throw new Error("revision 需要非负安全整数");
  if ("pause" in input && "hold" in input) throw new Error("pause 和 hold 只能指定一个");
  const scope = "pause" in input ? readPause(input.pause) : "hold" in input ? readHold(input.hold) : undefined;
  if (scope && move === undefined) return { revision, byRequest: false, scope };
  if (!Array.isArray(move) || !move.length) throw new Error("move 需要非空的相对移动数组");
  const targets = new Set<string>();
  const moves = Array.from(move, (row: unknown): Move => {
    if (!plainObject(row) || Object.keys(row).length !== 2 || !("target" in row) || !("before" in row || "after" in row)) {
      throw new Error("move 每项需要 target 及 before 或 after 之一");
    }
    const target = readReference(row.target);
    if (targets.has(target.key)) throw new Error("move 包含重复的目标");
    targets.add(target.key);
    return "before" in row ? { target, before: readReference(row.before) } : { target, after: readReference(row.after) };
  });
  return { revision, move: moves, byRequest, scope };
}

export function readActivation(value: unknown, revision: unknown): Activation {
  if (!plainObject(value)) throw new Error("批次激活记录无效");
  if (value.status === "held" && Object.keys(value).length === 1) return { status: "held" };
  const { status, intentDigest, queueRevision, pause, hold, ...extra } = value;
  if (status !== "active" || typeof intentDigest !== "string" || !intentDigest || Object.keys(extra).length) {
    throw new Error("批次激活意向无效");
  }
  if (queueRevision === undefined && pause === undefined && hold === undefined) return { status, intentDigest };
  if (!isRevision(queueRevision) || !isRevision(revision) || queueRevision > revision) {
    throw new Error("批次激活的队列修订无效");
  }
  if (pause === undefined && hold === undefined) return { status, intentDigest, queueRevision };
  const reason = pause === undefined ? hold : pause;
  if (!plainObject(reason) || (pause !== undefined && hold !== undefined)) throw new Error("插队回接范围无效");
  const { status: progress, ...scope } = reason;
  if (progress !== "waiting" && progress !== "released") throw new Error("插队回接状态无效");
  return hold === undefined
    ? { status, intentDigest, queueRevision, pause: { ...readPause(scope), status: progress } }
    : { status, intentDigest, queueRevision, hold: { ...readHold(scope), status: progress } };
}
