import { addAbortListener } from "node:events";
import { asJson, checkName } from "../../src/bindings.ts";
import type { Dispatch, Json, Load, Quotas, Registry } from "../../src/model.ts";
import { createRuntime, UnconfirmedCall } from "../../src/runtime.ts";
import { createScheduler } from "../../src/scheduler.ts";
import type { LocalRuntime } from "./runtime.ts";

type Source = { limits?: Quotas; scheduler?: Dispatch } & (
  | { registry: Registry; load?: never }
  | { load: Load; registry?: never }
);

export function localRuntime({ registry = new Map(), load, limits, scheduler }: Source): LocalRuntime {
  let closing: Promise<void> | undefined;
  const pending = new Set<Promise<Json>>();
  const queued = new Set<() => void>();
  const withdrawn = new Error("环境关闭，已撤销排队");
  // 共池的容量可能由本环境的依赖持有。只撤销尚未进入业务的本方申请，
  // 不能中止已在途的插件或按池名取消其他环境。共享键对应一次 execute。
  const dispatch: Dispatch | undefined = scheduler && {
    ...scheduler,
    async execute(info, start) {
      if (!info.binding.uses) return scheduler.execute(info, start);
      const controller = new AbortController();
      const signal = AbortSignal.any([info.signal, controller.signal]);
      function withdraw() {
        info.rejectQueued?.();
        controller.abort(withdrawn);
      }
      if (closing) withdraw();
      else queued.add(withdraw);
      try {
        return await scheduler.execute({ ...info, signal }, lease => {
          queued.delete(withdraw);
          // 获配后、交付前关闭，交由调度器 finally 结算，不进入插件。
          controller.signal.throwIfAborted();
          return start(lease);
        });
      } finally {
        queued.delete(withdraw);
      }
    },
  };
  const engine = createRuntime(registry, [], dispatch ?? (limits === undefined ? undefined : createScheduler(limits)));
  let current: { engine: typeof engine; load?: Source["load"] } | undefined = { engine, load };

  async function invoke(name: string, input: Json, signal?: AbortSignal) {
    const state = current;
    if (!state) throw new Error("$" + name + "：环境已关闭");
    let stage: "input" | "load" | "execute" = "input";
    try {
      signal?.throwIfAborted();
      checkName(name, "action");
      const value = asJson(input, "$" + name);
      stage = "load";
      const bindings = state.load ? await state.load(name, value) : undefined;
      signal?.throwIfAborted();
      stage = "execute";
      // 宿主用 shutdown 表示保留接续；应用传给 abort 的任意原因只表示取消。
      const controller = new AbortController();
      using cancellation = signal && addAbortListener(signal, () => controller.abort());
      return await state.engine.call(name, value, controller.signal, bindings, state.load);
    } catch (cause) {
      const status = cause instanceof UnconfirmedCall ? "unconfirmed"
        : signal?.aborted || cause === withdrawn ? "cancelled" : "failed";
      const reason = status === "cancelled" ? "已取消" : cause instanceof Error ? cause.message : "动作失败";
      throw Object.assign(new Error("$" + name + " " + stage + "：" + reason, { cause }), {
        action: name, stage, status,
      });
    }
  }

  return {
    async call(name, input, { signal } = {}) {
      const job = invoke(name, input, signal);
      pending.add(job);
      try {
        return await job;
      } finally {
        pending.delete(job);
      }
    },
    faults: { inspect: engine.faults.inspect, restore: engine.faults.restore },
    close() {
      if (closing) return closing;
      const state = current!;
      current = undefined;
      closing = Promise.allSettled(pending).then(() => state.engine.drain());
      for (const withdraw of queued) withdraw();
      return closing;
    },
  };
}
