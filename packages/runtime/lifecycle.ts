type Cleanup = () => void | Promise<void>;
type Scope = "environment" | "use";
type State = "starting" | "ready" | "stopping";
type Name<T> = keyof T & string;

export interface StartContext<T> {
  readonly signal: AbortSignal;
  get<K extends Name<T>>(name: K): T[K];
  /** 每取得一份资源就登记；启动失败也会逆序执行。 */
  defer(cleanup: Cleanup): void;
}

export type LifecycleBinding<Value, T = Record<string, unknown>> = {
  scope?: Scope;
  dependsOn?: readonly Name<T>[];
} & (
  | { create(context: StartContext<T>): Value | Promise<Value>; stop?(value: Value): void | Promise<void>;
      borrow?: never; disconnect?: never }
  | { borrow: Value; disconnect?(value: Value): void | Promise<void>; create?: never; stop?: never }
);

export interface Lease<Value> {
  readonly value: Value;
  /** 消费方自己的退订、断开或在途工作，先于提供方收尾。 */
  defer(cleanup: Cleanup): void;
  release(): Promise<void>;
}

type Holder = { holder: string };
type Instance = {
  name: string;
  id: number;
  holder: string;
  state: State;
  holders: Set<Holder>;
  dependencies: Map<string, Instance>;
  controller: AbortController;
  ready: Promise<void>;
  stopped?: Promise<void>;
  value: unknown;
  cleanups: Cleanup[];
};

function failure(node: Instance, stage: "create" | "stop" | "disconnect" | "cleanup" | "release", cause: unknown) {
  return Object.assign(new Error(node.holder + " " + stage + " 失败", { cause }), {
    binding: node.name, instance: node.id, stage,
  });
}

function checkErrors(errors: unknown[]) {
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "生命周期清理失败");
}

function defer(stack: Cleanup[], cleanup: Cleanup) {
  if (typeof cleanup !== "function") throw new TypeError("defer 需要清理函数");
  stack.push(cleanup);
}

async function unwind(node: Instance, stack: Cleanup[], stage: "cleanup" | "release", errors: unknown[]) {
  for (const cleanup of stack.reverse()) {
    try { await cleanup(); } catch (cause) { errors.push(failure(node, stage, cause)); }
  }
  stack.length = 0;
}

// 解除等待不会取消另一个持有者正在使用的初始化。
async function wait(ready: Promise<void>, signal: AbortSignal) {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    await Promise.race([ready, cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** 每次装配固定一份绑定；不按模块、对象内容或进程身份推测共享。 */
export function createLifecycle<T extends object>(bindings: {
  [K in keyof T]: LifecycleBinding<T[K], NoInfer<T>>;
}) {
  type Definition = LifecycleBinding<unknown, T> & { scope: Scope; dependsOn: readonly Name<T>[] };
  const definitions = new Map<string, Definition>();
  for (const [name, binding] of Object.entries<LifecycleBinding<unknown, T>>(bindings)) {
    if (!binding || typeof binding !== "object") throw new TypeError(name + "：需要生命周期绑定");
    const { scope = "environment", dependsOn = [], create, stop, disconnect } = binding;
    if (!name.trim() || (scope !== "environment" && scope !== "use")) throw new TypeError(name + "：无效的名称或 scope");
    if (!Array.isArray(dependsOn) || dependsOn.some(dep => typeof dep !== "string" || !dep.trim())) {
      throw new TypeError(name + "：dependsOn 需要绑定名数组");
    }
    const common = { scope, dependsOn: [...new Set(dependsOn)] };
    if ("borrow" in binding) {
      if ("create" in binding || "stop" in binding || (disconnect !== undefined && typeof disconnect !== "function")) {
        throw new TypeError(name + "：借用对象只允许 disconnect");
      }
      definitions.set(name, { ...common, borrow: binding.borrow, disconnect });
    } else {
      if (typeof create !== "function" || "disconnect" in binding || (stop !== undefined && typeof stop !== "function")) {
        throw new TypeError(name + "：需要 create 和可选的 stop");
      }
      definitions.set(name, { ...common, create, stop });
    }
  }
  const checked = new Set<string>();
  const path = new Set<string>();
  function check(name: string): Definition {
    const binding = definitions.get(name);
    if (!binding) throw new Error("未绑定依赖：" + [...path, name].join(" -> "));
    if (checked.has(name)) return binding;
    if (path.has(name)) throw new Error("生命周期依赖环：" + [...path, name].join(" -> "));
    path.add(name);
    for (const dep of binding.dependsOn) {
      const child = check(dep);
      if (binding.scope === "environment" && child.scope === "use") {
        throw new Error(name + "：共享实例不能持有使用期依赖 " + dep);
      }
    }
    path.delete(name);
    checked.add(name);
    return binding;
  }
  for (const name of definitions.keys()) check(name);

  const shared = new Map<string, Instance>();
  const live = new Set<Instance>();
  const retained = new Set<Instance>();
  const clients = new Set<() => Promise<void>>();
  const cancelledErrors: unknown[] = [];
  let sequence = 0;
  let closing: Promise<void> | undefined;

  // 同一使用图中的菱形依赖只取一次。先登记再启动，避免同步重入创建第二份。
  function take(name: string, holder: Holder, local: Map<string, Instance>) {
    const binding = definitions.get(name)!;
    const pool = binding.scope === "environment" ? shared : local;
    let node = pool.get(name);
    const previous = node?.stopped;
    if (!node || previous) {
      const id = ++sequence;
      const entry: Instance = {
        name, id, holder: name + "#" + id, state: "starting", holders: new Set(), dependencies: new Map(),
        controller: new AbortController(), value: undefined, cleanups: [],
        // 先占住下一次启动，让并发重试会合；旧实例退订和释放依赖后才能真正启动。
        ready: (previous ?? Promise.resolve()).then(() => {
          if (previous) live.add(entry);
          return start(entry, binding, local);
        }).catch(async (cause: unknown) => {
          // 所有等待者看到同一份回滚结果。若最后一个持有者已退出，由它等候迟到结果并清理。
          if (entry.state === "stopping") throw cause;
          const errors = [cause];
          await dispose(entry, errors, true);
          checkErrors(errors);
        }),
      };
      if (!previous) live.add(entry);
      pool.set(name, entry);
      node = entry;
    }
    node.holders.add(holder);
    return node;
  }

  async function start(node: Instance, binding: Definition, local: Map<string, Instance>) {
    const { signal } = node.controller;
    for (const name of binding.dependsOn) {
      if (closing) throw new Error(node.name + "：环境已关闭");
      signal.throwIfAborted();
      const child = take(name, node, local);
      node.dependencies.set(name, child);
      await wait(child.ready, signal);
    }
    signal.throwIfAborted();
    if (closing) throw new Error(node.name + "：环境已关闭");
    let registering = true;
    try {
      node.value = binding.create ? await binding.create({
        signal,
        get(name) {
          const child = node.dependencies.get(name);
          if (!child) throw new Error(node.name + "：未声明依赖 " + name);
          return child.value as T[typeof name];
        },
        defer(cleanup) {
          if (!registering) throw new Error(node.name + "：初始化已结束");
          defer(node.cleanups, cleanup);
        },
      }) : binding.borrow;
      if (!signal.aborted) node.state = "ready";
    } catch (cause) {
      throw failure(node, "create", cause);
    } finally {
      registering = false;
    }
  }

  // 仅在交付给使用方时提交整个依赖图；未交付的共享依赖仍可随最后一次失败回滚。
  function retain(node: Instance, seen = new Set<Instance>()) {
    if (retained.has(node) || seen.has(node)) return;
    seen.add(node);
    for (const dep of node.dependencies.values()) retain(dep, seen);
    if (shared.get(node.name) === node) retained.add(node);
  }

  async function dispose(node: Instance, errors: unknown[], failed = false) {
    const binding = definitions.get(node.name)!;
    const stopped = Promise.withResolvers<void>();
    node.stopped = stopped.promise;
    node.state = "stopping";
    node.controller.abort();
    const created = !failed && await node.ready.then(() => true, () => false);
    if (created) {
      try {
        if (binding.create) await binding.stop?.(node.value);
        else await binding.disconnect?.(node.value);
      } catch (cause) {
        errors.push(failure(node, binding.create ? "stop" : "disconnect", cause));
      }
    }
    if (node.cleanups.length) await unwind(node, node.cleanups, "cleanup", errors);
    for (const child of [...node.dependencies.values()].reverse()) await drop(child, node, errors, failed);
    node.dependencies.clear();
    live.delete(node);
    if (shared.get(node.name) === node) shared.delete(node.name);
    stopped.resolve();
  }

  async function drop(node: Instance, holder: Holder, errors: unknown[], receivedFailure: boolean) {
    node.holders.delete(holder);
    if (node.holders.size || retained.has(node)) return;
    if (node.state !== "stopping") return dispose(node, errors);
    // live 只反映资源是否在场。同步清理也可能先于等待者结算，错误仍由 ready 保留。
    if (!receivedFailure) await node.ready.catch(error => errors.push(error));
  }

  async function acquire<K extends Name<T>>(
    name: K, { holder, signal }: { holder: string; signal?: AbortSignal },
  ): Promise<Lease<T[K]>> {
    if (closing) throw new Error(name + "：环境已关闭");
    if (!definitions.has(name)) throw new Error("未绑定实例：" + name);
    if (typeof holder !== "string" || !holder.trim()) throw new Error(name + "：需要持有者 holder");
    signal?.throwIfAborted();
    const client = { holder };
    const node = take(name, client, new Map());
    const cleanups: Cleanup[] = [];
    const ended = Promise.withResolvers<never>();
    const released = Promise.withResolvers<void>();
    let phase: "waiting" | "using" | "releasing" = "waiting";
    let receivedFailure = false;

    async function finish() {
      const errors: unknown[] = [];
      if (cleanups.length) await unwind(node, cleanups, "release", errors);
      await drop(node, client, errors, receivedFailure);
      clients.delete(release);
      if (signal?.aborted && !closing) cancelledErrors.push(...errors);
      checkErrors(errors);
    }

    function release() {
      if (phase !== "releasing") {
        if (phase === "waiting") ended.reject(signal?.reason ?? new Error(name + "：环境已关闭"));
        phase = "releasing";
        signal?.removeEventListener("abort", cancel);
        finish().then(released.resolve, released.reject);
      }
      return released.promise;
    }
    function cancel() {
      // 没有直接等待 release 的调用方，清理错误交给 close。
      void release().catch(() => {});
    }
    clients.add(release);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      await Promise.race([node.ready, ended.promise]);
      signal?.throwIfAborted();
      if (closing) throw new Error(name + "：环境已关闭");
      retain(node);
      phase = "using";
      return {
        value: node.value as T[K], release,
        defer(cleanup) {
          if (phase === "releasing") throw new Error(name + "：使用已结束");
          defer(cleanups, cleanup);
        },
      };
    } catch (cause) {
      if (!signal?.aborted && !closing) {
        receivedFailure = true;
        try { await release(); } catch (error) { throw new AggregateError([cause, error], name + "：启动与回滚均失败"); }
      }
      throw cause;
    }
  }

  function inspect() {
    const instances = new Map<string, { id: number; state: State; retained: boolean; holders: string[] }[]>();
    for (const node of live) {
      const group = instances.get(node.name) ?? [];
      group.push({ id: node.id, state: node.state, retained: retained.has(node), holders: [...node.holders].map(h => h.holder) });
      instances.set(node.name, group);
    }
    return [...definitions].map(([name, binding]) => ({
      name, scope: binding.scope, ownership: binding.create ? "owned" as const : "borrowed" as const,
      dependsOn: [...binding.dependsOn], instances: instances.get(name) ?? [],
    }));
  }

  function close() {
    if (closing) return closing;
    const pending = [...clients];
    closing = Promise.resolve().then(async () => {
      const errors = cancelledErrors;
      for (const result of await Promise.allSettled(pending.map(release => release()))) {
        if (result.status === "rejected") errors.push(result.reason);
      }
      for (const node of [...retained].reverse()) {
        retained.delete(node);
        await dispose(node, errors);
      }
      checkErrors(errors);
    });
    return closing;
  }

  return { acquire, inspect, close };
}
