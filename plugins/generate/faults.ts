import type { Channel } from "./channel.ts";

// 候选策略。一个调度器中，同一专用额度的所有绑定共享同一对象。
// 原文、HTTP 状态、异常和上游给出的动作都不是停发指令。
type Severe = "site-offline" | "account-unpaid" | "credential-invalid" | "upload-offline";
type SystemFault = "gateway-crash" | "engine-crash";
export type Evidence = Severe | SystemFault;
export type FaultState = { name: string; reason: Evidence; count: number; previous?: number };
type Options = {
  name: string;
  stopOn: readonly Severe[];
  consecutive?: number;
  // 受信宿主同步调额；把 snapshot() 与调度器、调用一起保存。
  current: (name: string) => number;
  setLimit: (name: string, value: number) => void;
};

export function createFaultLimit(options: Options, saved: FaultState | null = null) {
  const { name, stopOn, consecutive, current, setLimit } = options;
  const limit = current(name);
  if (!name.trim() || name !== name.trim() || !Number.isSafeInteger(limit) || limit < 0) {
    throw new Error("停发依赖需要已登记的专用额度");
  }
  if (consecutive !== undefined && (!Number.isSafeInteger(consecutive) || consecutive < 2)) {
    throw new Error("连续系统错误阈值需要至少为 2 的安全整数");
  }

  function threshold(reason: Evidence) {
    switch (reason) {
      case "gateway-crash": case "engine-crash": return consecutive;
      case "site-offline": case "account-unpaid": case "credential-invalid": case "upload-offline":
        return stopOn.includes(reason) ? 1 : undefined;
    }
  }

  let state: FaultState | null = null;
  if (saved) {
    const { reason, count, previous } = saved;
    const target = threshold(reason);
    if (saved.name !== name || !target || !Number.isSafeInteger(count) || count < 1 || count > target
      || (count === target) !== (previous !== undefined)
      || (previous !== undefined && (!Number.isSafeInteger(previous) || previous < 1 || limit !== 0))) {
      throw new Error("停发记录与依赖、阈值或当前额度不符");
    }
    state = { name, reason, count, ...(previous !== undefined && { previous }) };
  }

  return {
    name,
    get stopped() { return state?.previous !== undefined; },
    check() {
      if (state?.previous !== undefined && current(name) !== 0) throw new Error(name + "：停发调额未生效，请核对专用额度");
    },
    snapshot: () => state && { ...state },
    // 按该依赖上提交回包的顺序计数；无证据、成功、单项拒绝或异类错误打断连续性。
    observe(reason?: Evidence) {
      if (state?.previous !== undefined) return;
      const target = reason && threshold(reason);
      if (!reason || !target) {
        state = null;
        return;
      }
      const count = state?.reason === reason ? state.count + 1 : 1;
      if (count < target) {
        state = { name, reason, count };
        return;
      }
      const previous = current(name);
      if (!previous) return; // 不接管管理员手动关闭的额度。
      state = { name, reason, count, previous };
      // 调额异常不能把已经拿到的任务号变成受理不明；保留停发记录，在下一次准入前阻断。
      try { setLimit(name, 0); } catch { /* check() 拒绝继续，恢复快照时也校验实际额度。 */ }
    },
    restore() {
      if (state?.previous === undefined) throw new Error("该依赖没有待恢复的故障停发");
      if (current(name) !== 0) throw new Error("专用额度已被调整，不能覆盖");
      setLimit(name, state.previous);
      state = null;
    },
  };
}

export type SubmissionFaults = {
  dependencies: readonly ReturnType<typeof createFaultLimit>[];
  classify: (result: { reply: unknown } | { error: unknown }) => Evidence | undefined;
};

// 只观察提交；原回包、异常和查单继续由渠道解释。判据出错不改变受理事实。
export function watchSubmissions(module: Channel, { dependencies, classify }: SubmissionFaults): Channel {
  function observe(result: Parameters<typeof classify>[0]) {
    let reason: Evidence | undefined;
    try { reason = classify(result); } catch { /* 未识别 */ }
    for (const dependency of dependencies) dependency.observe(reason);
  }
  return {
    async submit(input, ctx) {
      let reply: unknown;
      try {
        reply = await module.submit(input, ctx);
      } catch (error) {
        observe({ error });
        throw error;
      }
      observe({ reply });
      return reply;
    },
    query: (task, ctx) => module.query(task, ctx),
  };
}
