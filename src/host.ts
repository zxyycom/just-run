import { hash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { asJson, digest, nested, preflight } from "./bindings.ts";
import { isCatalogState, openCatalog, type CatalogState } from "./catalog.ts";
import { readDocument } from "./config.ts";
import { readFaultState, type FaultState } from "./faults.ts";
import { object, type Json, type Quotas, type Registry, type Schedule, type Task } from "./model.ts";
import { expandRequest, readQuotas } from "./request.ts";
import { createRuntime, type Call } from "./runtime.ts";
import { createScheduler } from "./scheduler.ts";
import { openStore } from "./store.ts";

type Operation = "pause" | "resume" | "stop" | "rerun" | "cleanup";
type Outcome = { status: "done"; result: Json } | { status: "failed" | "cancelled" | "unconfirmed"; error: string };
type Status = "queued" | "running" | "paused" | Outcome["status"];
type Item = { task: Task; paused?: boolean; stopping?: boolean; outcome?: Outcome };
type Batch = {
  id: string; digest: string; versions: Record<string, string>; schedule: Schedule; items: Item[];
  paused?: boolean; rerun?: boolean;
};
type Saved = { limits: Quotas; catalog: CatalogState; batches: Batch[]; calls: Json; scheduler: unknown; faults: unknown };
type Event = { kind: string; revision: number };

// 只索引已确认的公开报告与执行状态。progress 是插件的私有接续信息。
function callsByPosition(snapshot: readonly Call[]) {
  const calls = new Map<string, Call["state"] & { report?: Json }>();
  for (const { state, positions, report } of snapshot) {
    const fact = { ...state, report };
    for (const at of Object.keys(positions)) calls.set(at, fact);
  }
  return calls;
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

function nameOf(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || value.trim() !== value) fail(400, field + " 需要非空名称");
  return value;
}

function snapshot(value: unknown): Saved | undefined {
  if (value === undefined) return;
  if (!object(value) || value.format !== 1 || !object(value.data)
    || value.checksum !== hash("sha256", JSON.stringify(value.data))) throw new Error("状态文件格式或摘要错误");
  const { limits, catalog, batches, scheduler, calls, faults } = value.data;
  if (faults === undefined) throw new Error("状态文件缺少故障快照");
  if (!isCatalogState(catalog)
    || !Array.isArray(batches) || !object(scheduler) || !Array.isArray(calls)) throw new Error("状态文件缺少托管记录");
  const ids = new Set<string>();
  for (const batch of batches) {
    if (!object(batch) || typeof batch.id !== "string" || ids.has(batch.id) || typeof batch.digest !== "string"
      || !object(batch.versions) || !object(batch.schedule) || !Array.isArray(batch.items) || !batch.items.length
      || !batch.items.every(i => object(i) && object(i.task) && typeof i.task.id === "string")) {
      throw new Error("批次记录不完整或提交号重复");
    }
    ids.add(batch.id);
  }
  return { limits: readQuotas(limits, "状态 limits", "limits"), catalog, batches, scheduler, calls, faults };
}

function missing(task: Task, registry: Registry, versions: Record<string, string>) {
  function find(action: string, input: Json): string | undefined {
    const binding = registry.get(action);
    if (!binding) return "$" + action + "@" + versions[action] + "：受信模块缺失、不可加载或摘要不符";
    for (const call of nested(binding, input).values()) {
      const error = find(call.action, call.input);
      if (error) return error;
    }
  }
  return find(task.action, task.input);
}

export async function readHostConfig(configPath: string) {
  const config = await readDocument(configPath);
  if (!object(config)) throw new Error("需要托管配置");
  const base = dirname(resolve(configPath));
  const state = resolve(base, nameOf(config.state, "state"));
  const log = config.log === undefined ? undefined : resolve(base, nameOf(config.log, "log"));
  const paths = [state, resolve(configPath), ...(log ? [log] : [])];
  if (new Set(paths.map(file => file.toLowerCase())).size !== paths.length) throw new Error("配置、状态和日志须分别保存");
  return { configPath, config, state, log };
}

export async function openHost(source: string | Awaited<ReturnType<typeof readHostConfig>>) {
  const { configPath, config, state, log } = typeof source === "string" ? await readHostConfig(source) : source;
  // 只让宿主持有读写生命周期所需的方法，避免清理批次后仍保留启动时的整份快照。
  const { saved: initial, ...store } = await openStore(state);
  try {
    const saved = snapshot(initial);
    const { consecutive, ...init } = object(config.init) ? config.init : {};
    const faultState = readFaultState(consecutive, saved?.faults);
    const catalog = await openCatalog(configPath, init, config.catalog, saved);
    return await start(store, catalog, faultState, saved, log);
  } catch (error) {
    await store.close();
    throw error;
  }
}

async function start(
  store: Pick<Awaited<ReturnType<typeof openStore>>, "save" | "close">, catalog: Awaited<ReturnType<typeof openCatalog>>,
  faultState: FaultState, saved?: Saved, log?: string,
) {
  const limits = catalog.limits;
  const batches = new Map(saved?.batches.map(batch => [batch.id, batch]));
  const scheduler = createScheduler(limits, saved?.scheduler);
  const runtime = createRuntime(catalog.bindings(), saved?.calls, scheduler, checkpoint, faultState);
  const { faults } = runtime;
  let confirmed = callsByPosition(runtime.snapshot());
  const active = new Map<Item, AbortController>();
  const unavailable = new Map<Item, string>();
  const listeners = new Set<(event: Event) => void>();
  let revision = 0;
  let failed: Error | undefined;
  let closing: Promise<void> | undefined;
  let tail = Promise.resolve();
  let persisted = saved ? hash("sha256", JSON.stringify(saved)) : "";
  let writing = Promise.resolve();
  let pendingCalls: Promise<void> | undefined;
  let capturedProgress = runtime.progressRevision;

  // 控制请求与结果发布串行，运行和插件保存不占用控制队列。
  function serial<T>(fn: () => T | Promise<T>) {
    if (closing) return Promise.reject(Object.assign(new Error("宿主正在关闭"), { statusCode: 503 }));
    const result = tail.then(() => {
      if (failed) throw failed;
      return fn();
    });
    tail = result.then(() => {}, () => {});
    return result;
  }

  function notify(kind: string) {
    const event = { kind, revision: ++revision };
    for (const listener of listeners) void Promise.resolve().then(() => listener({ ...event })).catch(() => {});
    const line = JSON.stringify({ ...event, at: new Date() });
    if (log) void appendFile(log, line + "\n", { mode: 0o600 }).catch(() => {});
    else {
      try { console.error(line); } catch { /* 控制台不可用不影响执行 */ }
    }
  }

  function checkpoint(kind: string) {
    // 同轮并发调用共用一次快照，均等到落盘后才能继续。取快照前先分开下一组。
    if (kind !== "call") return persist(kind);
    return pendingCalls ??= Promise.resolve().then(() => {
      pendingCalls = undefined;
      return persist(kind);
    });
  }

  async function persist(kind: string) {
    if (failed) throw failed;
    try {
      const data = {
        limits, catalog: catalog.snapshot(), batches: [...batches.values()],
        scheduler: scheduler.snapshot(), calls: runtime.snapshot(), faults: faults.snapshot(),
      } satisfies Saved;
      capturedProgress = runtime.progressRevision;
      const checksum = hash("sha256", JSON.stringify(data));
      if (checksum === persisted) return await writing;
      persisted = checksum;
      writing = store.save({ format: 1, data, checksum }).then(() => {
        confirmed = callsByPosition(data.calls);
        notify(kind);
      });
      await writing;
    } catch (cause) {
      failed ??= Object.assign(new Error("托管快照写入失败，执行已中止", { cause }), { statusCode: 503 });
      for (const controller of active.values()) controller.abort("shutdown");
      throw failed;
    }
  }

  function get(id: string) {
    return batches.get(id) ?? fail(404, "提交号不存在");
  }

  function view(batch: Batch, rows = scheduler.inspect()) {
    const { id } = batch;
    const items = batch.items.map(item => {
      const { task, paused } = item;
      const error = unavailable.get(item);
      const outcome = error ? { status: "unconfirmed" as const, error } : item.outcome;
      const calls = rows.filter(row => row.batchId === id && row.id === task.id);
      const fact = confirmed.get(JSON.stringify([id, task.id]));
      const running = fact?.status === "running" || calls.some(call => call.status === "running");
      const status: Status = outcome?.status ?? (batch.paused || paused ? "paused" : running ? "running" : "queued");
      return { id: task.id, action: task.action, version: batch.versions[task.action], status,
        ...structuredClone(outcome), reasons: calls.flatMap(c => c.reasons),
        ...(fact?.report !== undefined ? { progress: structuredClone(fact.report) } : {}) };
    });
    const order: Status[] = ["running", "queued", "paused", "unconfirmed", "failed", "cancelled", "done"];
    return { id, status: order.find(s => items.some(i => i.status === s))!, items };
  }

  function dispatch(batch: Batch) {
    const bindings = catalog.bindings(batch.versions);
    for (const item of batch.items) {
      if (active.has(item)) continue;
      const fact = confirmed.get(JSON.stringify([batch.id, item.task.id]));
      // 调用可能已结算，但进程在宿主写回执前退出。恢复时直接采纳已确认事实。
      if (item.outcome && !(item.outcome.status === "unconfirmed" && fact?.status === "running")) continue;
      if (fact?.status === "done") {
        item.outcome = { status: "done", result: fact.result };
        continue;
      }
      if (fact?.status === "cancelled") {
        item.outcome = { status: "cancelled", error: "已停止" };
        continue;
      }
      if (item.stopping) {
        item.outcome = { status: "unconfirmed", error: "停止中断，须核对原调用" };
        continue;
      }
      delete item.outcome;
      const error = missing(item.task, bindings, batch.versions);
      if (error) {
        unavailable.set(item, error);
        continue;
      }
      const controller = new AbortController();
      active.set(item, controller);
      // 显式重跑须创建根调用；其余动作仍可复用原有的按需取值。
      const root = bindings.get(item.task.action)!;
      const registry = batch.rerun && root.plugin.key
        ? new Map(bindings).set(item.task.action, { ...root, plugin: { ...root.plugin, key: undefined } })
        : bindings;
      const work = runtime.run([item.task], batch.id, controller.signal, batch.schedule, registry);
      void work.then<Outcome, Outcome>(
        ([{ result }]) => ({ status: "done", result }),
        () => {
          const status = runtime.status(batch.id, item.task.id);
          if (status === "unconfirmed" || (status === "running" && !item.stopping)) {
            return { status: "unconfirmed", error: "调用结果未确认，请按原身份核对" };
          }
          if (item.stopping) return { status: "cancelled", error: "已停止" };
          return { status: "failed", error: "$" + item.task.action + " 调用失败" };
        },
      ).then(outcome => serial(async () => {
        active.delete(item);
        item.outcome = outcome;
        delete item.stopping;
        await checkpoint("settle");
      })).catch(() => { /* 关闭时按调用快照接续；保存失败已锁死宿主 */ });
    }
  }

  async function accept(batch: Batch) {
    const registry = catalog.bindings(batch.versions);
    const tasks = batch.items.map(item => item.task);
    try {
      preflight(tasks, registry);
      scheduler.check(tasks, registry, batch.id, batch.schedule);
    } catch (error) {
      fail(400, error instanceof Error ? error.message : "整批预检失败");
    }
    batches.set(batch.id, batch);
    await checkpoint("submit");
    dispatch(batch);
    return view(batch);
  }

  async function submit(id: string, input: Json) {
    nameOf(id, "id");
    const request = asJson(input, "请求");
    const fingerprint = digest(request);
    const prior = batches.get(id);
    if (prior) {
      if (prior.digest !== fingerprint) fail(409, "提交号已用于其他内容");
      return view(prior);
    }
    let expanded;
    try {
      expanded = expandRequest(request, catalog.bindings());
    } catch (error) {
      fail(400, error instanceof Error ? error.message : "请求展开失败");
    }
    return accept({
      id, digest: fingerprint, versions: Object.fromEntries(catalog.active),
      items: expanded.tasks.map(task => ({ task })), schedule: expanded.schedule ?? {},
    });
  }

  async function cleanup(batch: Batch) {
    const { id } = batch;
    if (batch.items.some(i => !i.outcome || i.outcome.status === "unconfirmed")
      || scheduler.inspect().some(row => row.batchId === id && ["pending", "paused", "running"].includes(row.status))) {
      fail(409, "只能清理已结算的整批任务");
    }
    const prior = view(batch);
    try {
      runtime.cleanup(id);
      scheduler.disposeBatch(id);
    } catch {
      fail(409, "仍有调用或其他批次引用，无法清理");
    }
    batches.delete(id);
    await checkpoint("cleanup");
    return { ...prior, removed: true };
  }

  async function control(id: string, op: Operation, target?: string) {
    const batch = get(id);
    const items = batch.items.filter(i => target === undefined || i.task.id === target);
    if (!items.length) fail(404, "任务项不存在");
    if (op === "cleanup") {
      if (target !== undefined) fail(400, "清理须指定整批");
      return cleanup(batch);
    }
    if (op === "rerun") {
      if (items.some(i => !i.outcome || i.outcome.status === "unconfirmed")) fail(409, "仅可重跑已结算项");
      const next = randomUUID();
      return accept({
        id: next, rerun: true, digest: digest([id, next]), versions: batch.versions,
        schedule: batch.schedule, items: items.map(({ task }) => ({ task })),
      });
    }
    if (op !== "pause" && op !== "resume" && op !== "stop") fail(400, "不支持的控制动作");
    const selected = items.filter(i => !i.outcome && !i.stopping);
    const scope = target === undefined ? batch : items[0];
    // 原项退出后仍可解除其暂停范围，不能把仍被引用的嵌套调用锁死。
    if (!selected.length && !(op === "resume" && scope.paused)) return view(batch);
    if (op === "stop") {
      for (const item of selected) item.stopping = true;
    } else if (op === "pause") {
      scope.paused = true;
      scheduler.block(id, target);
    } else {
      delete scope.paused;
      scheduler.unblock(id, target);
    }
    await checkpoint(op);
    if (op === "stop") for (const item of selected) active.get(item)?.abort();
    return view(batch);
  }

  function inspect() {
    return {
      limits: { ...limits }, usage: scheduler.usage(), items: scheduler.inspect(),
      plugins: catalog.inspect(), faults: faults.inspect(),
    };
  }

  async function manage(action: string, input: Json) {
    if (!object(input)) fail(400, "管理参数需要对象");
    const keys = Object.keys(input);
    function fields(...allowed: string[]) {
      if (keys.some(key => !allowed.includes(key))) fail(400, "不支持的管理参数");
    }
    switch (action) {
      case "inspect":
        fields();
        return inspect();
      case "restore-fault": {
        fields("name");
        const name = nameOf(input.name, "name");
        if (!faults.access.stopped(name)) fail(409, "该依赖没有待恢复的故障停发");
        try {
          await faults.restore(name);
        } catch (error) {
          throw failed ?? error;
        }
        return inspect();
      }
      case "set-limit": {
        fields("name", "value", "limit", "dryRun");
        const name = nameOf(input.name, "name");
        if (!Object.hasOwn(limits, name)) fail(404, "共享额度不存在");
        const value = "value" in input ? input.value : input.limit;
        if (("limit" in input && "value" in input) || typeof value !== "number" || !Number.isSafeInteger(value)
          || value < 0 || ("dryRun" in input && typeof input.dryRun !== "boolean")) fail(400, "调额参数无效");
        if (input.dryRun) return { ...inspect(), dryRun: true, proposed: { [name]: value } };
        if (limits[name] === value) return inspect();
        scheduler.setLimit(name, value);
        limits[name] = value;
        break;
      }
      case "register": {
        fields("name", "alias");
        const name = nameOf(input.name, "name");
        const alias = nameOf(input.alias, "alias");
        try {
          if (!await catalog.register(name, alias)) return inspect();
        } catch {
          fail(409, "注册失败：请核对受信别名、模块、版本和额度");
        }
        break;
      }
      case "unload": {
        fields("name");
        if (!catalog.active.delete(nameOf(input.name, "name"))) fail(404, "实例未注册");
        break;
      }
      case "cleanup":
        fields("id");
        return cleanup(get(nameOf(input.id, "id")));
      default: fail(404, "未知管理动作");
    }
    await checkpoint(action);
    return inspect();
  }

  if (!saved) await checkpoint("init");
  for (const batch of batches.values()) dispatch(batch);
  const timer = setInterval(() => {
    // 只有报告与动态占用不要求立即保存。停发、暂停或等额度时无需反复复制整份历史。
    if (!failed && active.size && capturedProgress !== runtime.progressRevision) {
      void checkpoint("progress").catch(() => {});
    }
  }, 500).unref();

  async function close() {
    clearInterval(timer);
    try {
      await tail;
      for (const controller of active.values()) controller.abort("shutdown");
      await runtime.drain();
      await checkpoint("close");
    } finally {
      await store.close();
    }
  }

  return {
    submit: (id: string, request: Json) => serial(() => submit(id, request)),
    query: (id: string) => serial(() => view(get(id))),
    list: (offset: number, limit: number) => serial(() => {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) fail(400, "分页参数无效");
      const rows = scheduler.inspect();
      const items = [...batches.values()].slice(offset, offset + limit).map(batch => view(batch, rows));
      return { offset, limit, total: batches.size, items };
    }),
    control: (id: string, op: Operation, item?: string) => serial(() => control(id, op, item)),
    manage: (action: string, input: Json) => serial(() => manage(action, input)),
    slots: () => serial(() => Object.fromEntries([...catalog.bindings()].map(([name, b]) => [name, [...b.slots ?? []]]))),
    subscribe(listener: (event: Event) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => closing ??= close(),
  };
}
