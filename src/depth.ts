import { AsyncLocalStorage } from "node:async_hooks";

/** 每个实例只限制自身的嵌套层数。并发分支继承父层，不共用可变计数。 */
export function createDepthGuard(maxDepth = 64) {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) throw new RangeError("maxDepth 需要正安全整数");
  const depth = new AsyncLocalStorage<number>();
  return function guard<T>(work: () => T): T {
    const parent = depth.getStore() ?? 0;
    if (parent >= maxDepth) throw new RangeError("超过最大嵌套深度 " + maxDepth + "，请检查调用链的终止条件");
    return depth.run(parent + 1, work);
  };
}

// Runtime、Settings 和独立命令可能各自内联本模块；同一环境的动作必须延续调用深度。
const key = Symbol.for("just-run.action-depth");
const shared: typeof globalThis & { [key]?: ReturnType<typeof createDepthGuard> } = globalThis;
/** @internal */
export const withActionDepth = shared[key] ??= createDepthGuard();
