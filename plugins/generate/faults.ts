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

// 到达时排位置，解包后填分类。只按站点排列计数，不等待其他账号的提交或查单。
type Entry = { reason?: "unknown" | null };
const replies = new WeakMap<Faults, Map<string, Entry[]>>();

export function submission(ctx: Context, site: string, account: string, classify: FaultOptions["classify"]) {
  const { faults } = ctx;
  const sites = replies.get(faults) ?? new Map<string, Entry[]>();
  replies.set(faults, sites);
  const entry: Entry = {};
  let queue: Entry[] | undefined;
  function received() {
    queue = sites.get(site) ?? [];
    sites.set(site, queue);
    queue.push(entry);
  }

  function count(reason: "unknown" | null) {
    if (!queue) received(); // 无 HTTP 的受信渠道，以渠道返回为准。
    entry.reason = reason;
    while (queue?.[0]?.reason !== undefined) {
      const next = queue[0].reason;
      queue.shift();
      faults.observe(site, next);
    }
    if (queue && !queue.length && sites.get(site) === queue) sites.delete(site);
  }

  return {
    received,
    blocked() {
      if (faults.stopped(site)) return site;
      if (faults.stopped(account)) return account;
    },
    observe(result: Result, fallback: "unknown" | null) {
      let reason: Classification;
      try { reason = classify?.(result); } catch { /* 按未解释的回包处理 */ }
      switch (reason) {
        case "account-unpaid": case "credential-invalid":
          faults.observe(account, reason);
          return count(null);
        case "site-offline":
          // 确切停服立即生效，恢复后旧回包不能重新写入计数。
          if (queue) queue.length = 0;
          return faults.observe(site, reason);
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
