// 宿主按修订加载动作入口；与工作流共享探针，让实际插件启动而不是轮询推进断言。
export const keys: string[] = [];
export const starts: string[] = [];
export const failures: string[] = [];
const entered = new Map<string, PromiseWithResolvers<void>>();
const gates = new Map<string, PromiseWithResolvers<void | "fail">>();

export function releaseAll() {
  for (const gate of gates.values()) gate.resolve();
}

export function hold(name: string) {
  const gate = Promise.withResolvers<void | "fail">();
  gates.set(name, gate);
  return gate.resolve;
}

export function signal(name: string) {
  let event = entered.get(name);
  if (!event) entered.set(name, event = Promise.withResolvers<void>());
  return event;
}

export async function step(name: string) {
  starts.push(name);
  signal(name).resolve();
  return gates.get(name)?.promise;
}

export async function waitFor(...names: string[]) {
  const timeout = Promise.withResolvers<never>();
  using timer = setTimeout(() => timeout.reject(new Error("等待 " + names + " 超时，已启动：" + starts)), 5_000);
  await Promise.race([Promise.all(names.map(name => signal(name).promise)), timeout.promise]);
}

export function reset() {
  keys.length = 0;
  starts.length = 0;
  failures.length = 0;
  entered.clear();
  gates.clear();
}
