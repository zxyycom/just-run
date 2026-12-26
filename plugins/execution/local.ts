import type { ActionSource, Dispatch, LocalRuntime, Quotas } from "@just-run/contracts";
import optional from "./optional.cts";
import { openSession } from "./session.ts";

export function createLocalScheduler(limits: Quotas) {
  return optional.schedulerModule().createScheduler(limits);
}

export function localRuntime({ registry = new Map(), load, limits, scheduler }: ActionSource & { scheduler?: Dispatch }): LocalRuntime {
  const pool = scheduler ? { shared: scheduler } : limits === undefined ? undefined : { owned: createLocalScheduler(limits) };
  return openSession(registry, load, pool);
}
