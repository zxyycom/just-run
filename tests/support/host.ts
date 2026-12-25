import { mkdir } from "node:fs/promises";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../../plugins/just-run/service/host/host.ts";
import { projectWorkspace } from "./workspace.ts";

export type Host = Awaited<ReturnType<typeof openHost>>;

// 同一份状态一次只交给一个宿主写入。重开前等待上一个宿主完成收尾。
export async function hostFixture(t: TestContext) {
  const workspace = await projectWorkspace(t);
  await mkdir(workspace.home);
  let current: Host | undefined;
  async function close() {
    const host = current;
    current = undefined;
    await host?.close();
  }
  workspace.cleanup.defer(close);
  async function open(name = "host.json", clock?: Parameters<typeof openHost>[1]) {
    await close();
    current = await openHost(workspace.file(name), clock);
    return current;
  }
  return { ...workspace, open, close };
}

type Receipt = Awaited<ReturnType<Host["query"]>>;

export async function waitForReceipt(
  host: Host,
  id: string,
  ready: (view: Receipt) => boolean = view => view.status !== "queued" && view.status !== "running",
) {
  const deadlineMs = performance.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (ready(view)) return view;
    if (performance.now() >= deadlineMs) throw new Error(`等待回执超时：${id}，最后状态 ${view.status}`);
    await delay(5);
  }
}
