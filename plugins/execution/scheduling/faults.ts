import { faultReasons, object, type FaultReason, type Faults } from "../../contracts/model.ts";

type Entry = { name: string; reason: FaultReason; count: number; stopped: boolean };
export type FaultState = { threshold: number | false; entries: Map<string, Entry> };
export type FaultChange = "fault" | "restore-fault";

function checkName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !name || name.trim() !== name) throw new Error("故障依赖需要非空名称，不能带首尾空白");
}

function checkReason(reason: unknown): asserts reason is FaultReason {
  if (!faultReasons.some(value => value === reason)) throw new Error("故障原因无效");
}

export function readFaultState(consecutive: unknown = 3, saved?: unknown): FaultState {
  if (saved !== undefined && !object(saved)) throw new Error("故障快照需要对象");
  const rows = saved ? saved.entries : [];
  if (!Array.isArray(rows)) throw new Error("故障快照缺少记录");
  const threshold = saved ? saved.consecutive : consecutive;
  if (threshold !== false && (typeof threshold !== "number" || !Number.isSafeInteger(threshold) || threshold < 2)) {
    throw new Error((saved ? "故障快照" : "init") + ".consecutive 需要至少为 2 的安全整数或 false");
  }
  const entries = new Map<string, Entry>();
  for (const row of rows) {
    if (!object(row)) throw new Error("故障快照记录格式错误");
    const { name, reason, count, stopped } = row;
    checkName(name);
    checkReason(reason);
    const limit = reason === "unknown" ? threshold : 1;
    if (entries.has(name) || limit === false || typeof count !== "number" || !Number.isSafeInteger(count)
      || count < 1 || count > limit || stopped !== (count === limit)) {
      throw new Error("故障快照依赖重复或计数、停发状态与阈值不符");
    }
    entries.set(name, { name, reason, count, stopped });
  }

  return { threshold, entries };
}

export function createFaults({ threshold, entries } = readFaultState(), save?: (kind: FaultChange) => Promise<void>) {
  const restoring = new Set<string>();
  const waiting = new Map<string, Set<() => void>>();

  function stopped(name: string) {
    checkName(name);
    return entries.get(name)?.stopped === true;
  }

  async function wait(name: string, signal: AbortSignal) {
    signal.throwIfAborted();
    while (stopped(name)) {
      const group = waiting.get(name) ?? new Set<() => void>();
      waiting.set(name, group);
      const wake = Promise.withResolvers<void>();
      const resume = () => wake.resolve();
      group.add(resume);
      signal.addEventListener("abort", resume, { once: true });
      try {
        await wake.promise;
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener("abort", resume);
        group.delete(resume);
        if (!group.size) waiting.delete(name);
      }
    }
  }

  function observe(name: string, reason: FaultReason | null) {
    // 已停发时，迟到的回包不能清除停发，也不能替换管理员要核对的原因。
    if (stopped(name)) return;
    if (reason === null) {
      if (!entries.delete(name)) return;
    } else {
      checkReason(reason);
      const limit = reason === "unknown" ? threshold : 1;
      if (limit === false) return;
      const count = reason === "unknown" ? (entries.get(name)?.count ?? 0) + 1 : 1;
      entries.set(name, { name, reason, count, stopped: count === limit });
    }
    // 同步记账并立即排入原有串行写入口；保存失败由运行时中止派发。
    void save?.("fault").catch(() => {});
  }

  async function restore(name: string) {
    if (!stopped(name) || restoring.has(name)) throw new Error("该依赖没有待恢复的故障停发");
    // 所有并发快照都提交清零后的状态；写入确认前仍对新调用和旧等待者停发。
    restoring.add(name);
    try {
      if (save) await save("restore-fault");
      entries.delete(name);
      for (const wake of waiting.get(name) ?? []) wake();
    } finally {
      restoring.delete(name);
    }
  }

  const access: Faults = Object.freeze({ stopped, wait, observe });
  const inspect = () => Array.from(entries.values(), row => ({ ...row }));
  return {
    access, inspect, restore,
    snapshot: () => ({ consecutive: threshold, entries: inspect().filter(row => !restoring.has(row.name)) }),
  };
}
