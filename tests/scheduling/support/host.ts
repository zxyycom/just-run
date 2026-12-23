import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Host } from "../../support/host.ts";

export async function inspect(host: Host) {
  const state = await host.manage("inspect", {});
  assert("queue" in state);
  return state;
}

export type Inspection = Awaited<ReturnType<typeof inspect>>;

export async function inspectUntil(host: Host, ready: (state: Inspection) => boolean) {
  const deadline = performance.now() + 5000;
  for (;;) {
    const state = await inspect(host);
    if (ready(state)) return state;
    if (performance.now() >= deadline) {
      const items = state.items.map(row => [row.batchId, row.id, row.status, row.request?.status]);
      throw new Error("等待调度状态超时：" + JSON.stringify(items));
    }
    await delay(5);
  }
}

export async function until(ready: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + 5000;
  while (!await ready()) {
    if (performance.now() >= deadline) throw new Error("等待宿主事件超时");
    await delay(5);
  }
}
