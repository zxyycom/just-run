export function nextTime(at: number, next: unknown) {
  if (next === null) return null;
  if (typeof next !== "number" || !Number.isSafeInteger(next) || next <= at) {
    throw new Error("策略未成功返回晚于本轮的 nextAt 或 null，已停检");
  }
  return next;
}

// 只计算到期时刻。动作传入明确的本轮时刻，方便离线复跑。
export function after({ at, delay }: { at: number; delay: number | null }) {
  if (!Number.isSafeInteger(at) || at < 0) throw new Error("at 需要非负安全整数");
  return { nextAt: nextTime(at, delay === null ? null : at + delay) };
}
