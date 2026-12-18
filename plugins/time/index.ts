import { TriggerDriver, Triggers, type TriggerClock, type TriggerRecord } from "../../vendor/scheduler-core/src/triggers.ts";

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

// 不依赖服务的单对象计时器。上一次回调结束后才唤醒下一次，错过的周期合并到最近一轮。
export function scheduleTime(
  plan: { at: number; every?: number; policy?: boolean },
  callback: (record: TriggerRecord) => Promise<{ nextAt: number | null } | void>,
  onError: (error: unknown) => void, clock?: TriggerClock,
) {
  const engine = new Triggers([{ rule: "local", object: "timer", kind: "time", at: plan.at, everyMs: plan.every }]);
  async function run(now: number) {
    for (const record of engine.tick(now)) {
      const result = await callback(record);
      if (plan.policy) engine.plan({ rule: record.rule, object: record.object, version: record.occurrence,
        at: nextTime(record.at, result?.nextAt) });
    }
    driver.arm(engine.next());
  }
  const driver = new TriggerDriver(now => { void run(now).catch(onError); }, clock);
  driver.arm(engine.next());
  return () => driver.close();
}
