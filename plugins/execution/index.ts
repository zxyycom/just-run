import { randomUUID } from "node:crypto";
import { nested } from "@just-run/contracts/slots";
import { preflightWithWarnings } from "@just-run/schema/preflight";
import {
  type ActionSource, type CliContext, type Json, type Load, type Quotas,
  type Registry, type Schedule, type Task, type TaskRelations, type UnverifiedCallback,
} from "@just-run/contracts";
import { createRuntime } from "./runtime.ts";
import { rejectRelations } from "./local-policy.ts";
import { createLocalScheduler } from "./local.ts";

export { createRuntime, InvalidActionResult, UnconfirmedCall, type Call, type DeclaredBinding } from "./runtime.ts";

type Batch = {
  registry: Registry; limits?: Quotas; load?: Load;
  request: { tasks: Task[]; schedule?: Schedule };
};

type Selected = Pick<Task, "action" | "input">;

function localDispatch(registry: Registry, calls: Selected[], limits?: Quotas, schedule?: Schedule) {
  // 未给出池时仍要检查槽位中选到的 uses，但不能让同表的无关绑定强制装入调度器。
  function hasDemand({ action, input }: Selected): boolean {
    const binding = registry.get(action);
    if (!binding) return false;
    if (binding.uses !== undefined) return true;
    if (binding.slots?.length || binding.callbacks) {
      for (const call of nested(binding, input).values()) if (hasDemand(call)) return true;
    }
    return false;
  }
  if (!limits && !schedule && !calls.some(hasDemand)) return;
  return createLocalScheduler(limits ?? {});
}

// 一次性入口共同持有运行时，失败时先撤销并等待收尾，再让调用方释放连接、暂存文件或回执锁。
async function execute<T>(
  registry: Registry, dispatch: ReturnType<typeof localDispatch>,
  start: (runtime: ReturnType<typeof createRuntime>, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const runtime = createRuntime(registry, [], dispatch);
  const controller = new AbortController();
  try {
    const work = start(runtime, controller.signal);
    if (!dispatch) return await work;
    // 只有调度等待才需要在事件循环耗尽时诊断父子额度互锁。
    const idle = Promise.withResolvers<never>();
    const beforeExit = () => {
      const blocked = dispatch.inspect().find(item => item.reasons.length);
      if (!blocked) return idle.reject(new Error("本地执行未完成，已无可推进的工作"));
      const { name, used, amount, limit } = blocked.reasons[0];
      idle.reject(new Error(blocked.id + " $" + blocked.action + "：初始额度不足，" + name +
        " 需要 " + amount + "，已用 " + used + "，上限 " + limit + "，请检查父调用是否已让出额度"));
    };
    process.once("beforeExit", beforeExit);
    try {
      return await Promise.race([work, idle.promise]);
    } finally {
      process.off("beforeExit", beforeExit);
    }
  } catch (error) {
    // 插件抛出的值不能充当宿主的关停信号。
    controller.abort();
    await runtime.drain();
    throw error;
  }
}

export async function executeAction({ registry, load, limits }: ActionSource, action: string, input: Json, cli?: CliContext) {
  const bindings = registry ?? await load(action, input);
  const dispatch = localDispatch(bindings, [{ action, input }], limits);
  return execute(bindings, dispatch, (runtime, signal) => runtime.call(action, input, signal, bindings, { load, cli }));
}

type PreviewTask = Task & TaskRelations & { unverifiedCallbacks?: UnverifiedCallback[] };

export function executeBatch(batch: Batch): Promise<{ id: string; result: Json }[]>;
export function executeBatch(batch: Batch, preview: true): Promise<PreviewTask[]>;
export function executeBatch(batch: Batch, preview: boolean): Promise<PreviewTask[] | { id: string; result: Json }[]>;
export async function executeBatch({ registry, limits, load, request: { tasks, schedule } }: Batch, preview = false) {
  if (!preview) rejectRelations(schedule, "本地 run");
  const dispatch = localDispatch(registry, tasks, limits, schedule);
  const batchId = randomUUID();
  if (preview) {
    const { relations, ...policy } = schedule ?? {};
    const rows = tasks.map(task => {
      const unverifiedCallbacks = preflightWithWarnings([task], registry);
      if (!relations && !unverifiedCallbacks) return task;
      const waits = relations && Object.hasOwn(relations, task.id) ? relations[task.id] : undefined;
      return {
        ...task,
        ...(relations && { dependsOn: waits?.dependsOn ?? [], observes: waits?.observes ?? [] }),
        ...(unverifiedCallbacks && { unverifiedCallbacks }),
      };
    });
    dispatch?.check(tasks, registry, batchId, policy);
    return rows;
  }
  return execute(registry, dispatch, (runtime, signal) => runtime.run(tasks, batchId, signal, schedule, registry, load));
}
