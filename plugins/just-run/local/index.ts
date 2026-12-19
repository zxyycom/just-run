import { randomUUID } from "node:crypto";
import { preflight } from "../../../src/bindings.ts";
import { loadConfig, readDocument } from "../../../src/config.ts";
import { readProjectDefinition, requireProject } from "../../../src/manifest.ts";
import type { Quotas } from "../../../src/model.ts";
import { loadProjectRequest } from "../../../src/project.ts";
import { expandRequest } from "../../../src/request.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { command } from "../terminal.ts";

async function localDispatch(limits: Quotas) {
  const { createScheduler } = await import("../../../src/scheduler.ts");
  return createScheduler(limits);
}

// 父项持有子项所需的额度时，单项都没超限，但进程可能只剩无法兑现的等待。
async function finish<T>(work: Promise<T>, dispatch?: Awaited<ReturnType<typeof localDispatch>>): Promise<T> {
  if (!dispatch) return work;
  const idle = Promise.withResolvers<never>();
  function beforeExit() {
    const blocked = dispatch?.inspect().find(item => item.reasons.length);
    if (!blocked) return idle.reject(new Error("本地执行未完成，已无可推进的工作"));
    const { name, used, amount, limit } = blocked.reasons[0];
    idle.reject(new Error(blocked.id + " $" + blocked.action + "：初始额度不足，" + name +
      " 需要 " + amount + "，已用 " + used + "，上限 " + limit + "，请检查父调用是否已让出额度"));
  }
  process.once("beforeExit", beforeExit);
  try {
    return await Promise.race([work, idle.promise]);
  } finally {
    process.off("beforeExit", beforeExit);
  }
}

type LocalInput = { target: string; input?: string; config?: string; version?: string };

async function prepare({ target, input, config, version }: LocalInput) {
  const raw = input === undefined ? await readDocument(target) : { run: { ["$" + target]: input } };
  let prepared;
  if (config === undefined) {
    prepared = await loadProjectRequest(await readProjectDefinition(await requireProject()), raw, version);
  } else {
    const bindings = await loadConfig(config);
    prepared = { ...bindings, request: expandRequest(raw, bindings.registry), load: undefined };
  }
  const { registry, limits, request: { tasks, schedule } } = prepared;
  let managed = limits !== undefined || schedule !== undefined;
  if (!managed) {
    for (const binding of registry.values()) {
      if (binding.uses === undefined) continue;
      managed = true;
      break;
    }
  }
  const dispatch = managed ? await localDispatch(limits ?? {}) : undefined;
  const batchId = randomUUID();
  return { tasks, schedule, registry, dispatch, batchId, load: prepared.load };
}

export const preview = command<LocalInput>(async input => {
  const { tasks, schedule, registry, dispatch, batchId } = await prepare(input);
  preflight(tasks, registry);
  dispatch?.check(tasks, registry, batchId, schedule ?? {});
  return tasks;
});

export const run = command<LocalInput>(async input => {
  const { tasks, schedule, registry, dispatch, batchId, load } = await prepare(input);
  const work = createRuntime(registry, [], dispatch).run(tasks, batchId, undefined, schedule, registry, load);
  return finish(work, dispatch);
});
