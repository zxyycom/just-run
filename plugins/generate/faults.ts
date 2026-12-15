import type { Context, FaultReason, Faults } from "../../src/model.ts";

type Result = { reply: unknown } | { error: unknown };
type Classification = Exclude<FaultReason, "upload-offline"> | "ignored" | undefined;
export type FaultOptions = {
  site?: string;
  account?: string;
  classify?: (result: Result) => Classification;
};

export function faultName(name: string) {
  if (typeof name !== "string" || !name || name !== name.trim()) throw new Error("故障依赖名不能为空或带首尾空白");
  return name;
}

// 同一宿主的同名依赖共享本轮回包。停发即作废整轮，恢复后旧请求仍按原单
// 处理，但不能打断新计数、重新停发或占着新一轮的队首。
type Entry = { reason?: "unknown" | null };
type Round = { queue: Entry[]; current(): boolean; observe(reason: FaultReason | null): void };
const rounds = new WeakMap<Faults, Map<string, Round>>();

export function faultRound(faults: Faults, name: string): Round {
  const names = rounds.get(faults) ?? new Map<string, Round>();
  const prior = names.get(name);
  if (prior?.current()) return prior;
  rounds.set(faults, names);
  const round: Round = {
    queue: [],
    current: () => names.get(name) === round && !faults.stopped(name),
    observe(reason) {
      if (!round.current()) return;
      faults.observe(name, reason);
      if (faults.stopped(name)) {
        names.delete(name);
        round.queue.length = 0;
      }
    },
  };
  if (faults.stopped(name)) names.delete(name);
  else names.set(name, round);
  return round;
}

export function submission(ctx: Context, site: string, account: string, classify: FaultOptions["classify"]) {
  const { faults } = ctx;
  const target = faultRound(faults, site);
  const owner = faultRound(faults, account);
  const { queue } = target;
  const entry: Entry = {};
  let queued = false;
  function received() {
    if (queued) return;
    queued = true;
    queue.push(entry);
  }

  // 到达时排位置，解包后填分类。无 HTTP 的受信渠道以渠道返回为准。
  function count(reason: "unknown" | null) {
    received();
    entry.reason = reason;
    while (queue[0]?.reason !== undefined) {
      const next = queue[0].reason;
      queue.shift();
      target.observe(next);
    }
  }

  return {
    received,
    blocked() {
      if (!target.current()) return site;
      if (!owner.current()) return account;
    },
    observe(result: Result, fallback: "unknown" | null) {
      let reason: Classification;
      try { reason = classify?.(result); } catch { /* 按未解释的回包处理 */ }
      switch (reason) {
        case "account-unpaid": case "credential-invalid":
          owner.observe(reason);
          return count(null);
        case "site-offline":
          return target.observe(reason);
        case "unknown":
          return count(reason);
        case "ignored":
          return count(null);
        case undefined:
        default:
          return count(fallback);
      }
    },
    accepted: () => count(null),
  };
}
