// 入口按绑定修订分别加载；这里记录同一宿主实际启动和获配的工作。
export const runs: string[] = [];
export const starts: string[] = [];
export let gate: PromiseWithResolvers<void>;
export let broken: PromiseWithResolvers<void>;

export function reset() {
  runs.length = starts.length = 0;
  gate = Promise.withResolvers<void>();
  broken = Promise.withResolvers<void>();
}

export function run(id: string) {
  runs.push(id);
  return id;
}
