// 健康检查与回执共用的线上版本和标识；不需要载入队列或恢复记录。
export const executionControl = 1;
export const queueVersion = 2;
export const batchEvents = 1;

export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(id);
}
