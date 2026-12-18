import { asJson, checkName } from "../../src/bindings.ts";
import type { Json, Load, Quotas, Registry } from "../../src/model.ts";
import { createRuntime, UnconfirmedCall } from "../../src/runtime.ts";
import { createScheduler } from "../../src/scheduler.ts";
import type { LocalRuntime } from "./runtime.ts";

type Source = { limits?: Quotas } & (
  | { registry: Registry; load?: never }
  | { load: Load; registry?: never }
);

export function localRuntime({ registry = new Map(), load, limits }: Source): LocalRuntime {
  const engine = createRuntime(registry, [], limits === undefined ? undefined : createScheduler(limits));
  const pending = new Set<Promise<Json>>();
  let closing: Promise<void> | undefined;
  let current: { engine: typeof engine; registry: Registry; load?: Source["load"] } | undefined = { engine, registry, load };

  async function invoke(name: string, input: Json, signal?: AbortSignal) {
    const state = current;
    if (!state) throw new Error("$" + name + "：环境已关闭");
    let stage: "input" | "load" | "execute" = "input";
    try {
      signal?.throwIfAborted();
      checkName(name, "action");
      const value = asJson(input, "$" + name);
      stage = "load";
      const bindings = state.load ? await state.load(name, value) : state.registry;
      signal?.throwIfAborted();
      stage = "execute";
      // 宿主用 shutdown 表示保留接续；应用传给 abort 的任意原因只表示取消。
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        return await state.engine.call(name, value, controller.signal, bindings, state.load);
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    } catch (cause) {
      const status = cause instanceof UnconfirmedCall ? "unconfirmed" : signal?.aborted ? "cancelled" : "failed";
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
      return closing;
    },
  };
}
