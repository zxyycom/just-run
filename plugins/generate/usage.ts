import { randomUUID } from "node:crypto";
import { object, type Context, type Json, type Quotas } from "../../src/model.ts";

type Progress = { stage: "preparing"; version?: string; prepared?: Json }
  | { stage: "sending" | "unknown"; attempt: string }
  | { stage: "running"; id: string };

// 准备阶段可确认未发。已有外发意图或单号后，额度错误只能保留身份待续查。
export async function reserve(ctx: Context, target: Quotas, progress: Progress, prior?: Record<string, Json>) {
  let id: string;
  if (prior?.requestId !== undefined) {
    const saved = prior.target;
    if (typeof prior.requestId !== "string" || !prior.requestId || prior.requestId !== prior.requestId.trim() || !object(saved)
      || Object.keys(saved).length !== Object.keys(target).length
      || Object.entries(target).some(([key, amount]) => saved[key] !== amount)) {
      throw new Error("生成额度申请与原目标不符，请恢复原配置");
    }
    id = prior.requestId;
  } else {
    id = randomUUID();
    await ctx.save({ ...progress, requestId: id, target });
  }
  try {
    // 动作本身的 signal 已由调度器处理；额外绑定会把宿主 shutdown 误当作撤销申请。
    await ctx.requestUsage(target, { id });
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (!object(error) || error.code !== "cancelled" && error.code !== "exceeded" && error.code !== "deadlock") throw error;
    if (progress.stage !== "preparing") {
      await ctx.save(progress); // 本次申请已结束，下一次仍按原单核对。
      if (error.code === "exceeded") throw new Error("在途需求超过额度上限，请按原单核对");
      throw error;
    }
    const reason = error.code === "exceeded"
      ? "生成需求超过额度上限，请检查提交和在途额度"
      : error.code === "cancelled" ? "生成额度申请已撤销" : "生成额度申请互等";
    ctx.report({ stage: "failed", reason });
    return ctx.fail(reason);
  }
  ctx.signal.throwIfAborted();
}
