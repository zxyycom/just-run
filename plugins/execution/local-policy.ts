import type { Schedule } from "@just-run/contracts";

// 本地执行只拒绝托管专用的关系，不构图或查环。
export function rejectRelations(schedule: Schedule | undefined, at: string): void {
  if (schedule?.relations !== undefined) {
    throw new Error(at + " 不支持 /schedule/relations，请在托管批次顶层使用 batch submit");
  }
}
