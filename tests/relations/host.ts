import assert from "node:assert/strict";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openHost, readHostConfig, type idleGuard } from "../../plugins/just-run/service/host/host.ts";
import type { Json } from "../../packages/runtime/core/model.ts";
import { releaseAll, reset } from "../support/trace.ts";
import { projectWorkspace } from "../support/workspace.ts";

export type Host = Awaited<ReturnType<typeof openHost>>;
type View = Awaited<ReturnType<Host["query"]>>;

// 同一文件内逐项运行：合成插件与宿主共享探针和进程环境。
export async function prepareHost(t: TestContext, idle?: ReturnType<typeof idleGuard>) {
  const { put, cleanup } = await projectWorkspace(t);
  reset();
  const plain = join(import.meta.dirname, "job.ts");
  const keyed = join(import.meta.dirname, "keyed.ts");
  const path = await put("host.json", {
    state: "state", log: "events",
    init: { limits: { cpu: 3, gpu: 1 }, plugins: {
      job: { module: plain, uses: { cpu: 1 } },
      pair: { module: plain, uses: { cpu: 2 } },
      shared: { module: keyed, slots: ["/from"], uses: { cpu: 1 } },
      read: { module: plain, readOnly: true },
      keyed: { module: keyed, slots: ["/from"] },
    } },
  });
  const config = await readHostConfig(path);
  let host = await openHost(config, undefined, idle);
  cleanup.defer(() => {
    releaseAll();
    return host.close();
  });
  async function restart(state = config.state) {
    await host.close();
    host = await openHost({ ...config, state });
    return host;
  }
  return { host, restart, state: config.state };
}

export const tasks = (...ids: string[]) => ids.map(id => ({ id, run: { $job: { id } } }));

export function fanout(root: string, run: Json = { $job: { id: root } }) {
  return {
    tasks: [...tasks("must", "watch"), { id: root, run }],
    schedule: { relations: { must: { dependsOn: [root] }, watch: { observes: [root] } } },
  };
}

export async function inspect(host: Host) {
  const state = await host.manage("inspect", {});
  assert("queue" in state);
  return state;
}

export function blocked(view: View, id: string, by: string) {
  const item = view.items.find(item => item.id === id);
  assert(item?.status === "failed" && "error" in item && item.error.includes(by), JSON.stringify(item));
}

export function settled(view: View) {
  return view.items.every(item => ["done", "failed", "cancelled"].includes(item.status));
}

export function statuses(view: View) {
  return Object.fromEntries(view.items.map(item => [item.id, item.status]));
}

// 先订阅再读取，提交或结算早于订阅也不会漏掉。超时只限制等待，不参与派发顺序。
export async function receipt(host: Host, id: string, ready: (view: View) => boolean = v => v.status === "done") {
  let changed = Promise.withResolvers<void>();
  const unsubscribe = host.subscribe(() => changed.resolve());
  const timeout = Promise.withResolvers<never>();
  let last: View | undefined;
  using timer = setTimeout(() => {
    const status = last ? JSON.stringify(statuses(last)) : "未返回";
    timeout.reject(new Error(id + " 回执超时：" + status));
  }, 5000);
  try {
    for (;;) {
      last = await Promise.race([host.query(id), timeout.promise]);
      if (ready(last)) return last;
      if (settled(last)) {
        assert.fail(id + " 已结束，未达到预期状态：" + JSON.stringify(statuses(last)));
      }
      await Promise.race([changed.promise, timeout.promise]);
      changed = Promise.withResolvers<void>();
    }
  } finally {
    unsubscribe();
  }
}
