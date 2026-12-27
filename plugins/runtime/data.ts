import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import dataEvents from "./data-events.cts";
import { schema, validate, validator } from "@just-run/schema";
import { asJson } from "@just-run/contracts/json";
import { object } from "@just-run/contracts/values";
import type { Action, Context, Json } from "./local.ts";

export type DataOperation = "describe" | "read" | "create" | "write" | "update" | "acquire" | "release" | "dispose";
type Fields = Record<string, Json>;
type Scalar = string | number | boolean | null;
type Version = { object: string; revision: number };
type Snapshot = Version & { value: Json };
type Leases = Map<string, { snapshot: Snapshot; listener: Disposable }>;
type Change = (Version & { patch?: Fields }) | null;
type Handler = (input: Fields, context: Context) => unknown;

function record(properties: Fields) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

const id = { type: "string", minLength: 1 };
const count = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const base = { object: id, revision: count };
const version = record(base);
const reference = record({ ...base, lease: id });
const conflict = record({ status: { const: "conflict" }, current: version });
const commit = { anyOf: [version, conflict] };
const empty = record({});
const contracts: Record<DataOperation, Omit<Action, "default">> = {
  describe: {
    readOnly: true, schema: empty,
    resultSchema: {
      type: "object", required: ["operations", "schema", "lifetime", "current"],
      properties: {
        operations: { type: "array", items: id }, schema: { anyOf: [{ type: "object" }, { type: "boolean" }] },
        lifetime: { enum: ["instance", "persistent"] }, current: { anyOf: [version, { type: "null" }] },
        leases: count, revisions: count,
      },
    },
  },
  read: { readOnly: true, schema: empty, resultSchema: record({ ...base, value: true }) },
  create: { schema: record({ value: true }), resultSchema: version },
  write: { schema: record({ ...base, value: true }), resultSchema: commit },
  update: { schema: record({ ...base, patch: { type: "object" } }), resultSchema: commit },
  acquire: { schema: { anyOf: [empty, version] }, resultSchema: reference },
  release: { schema: reference, resultSchema: { type: "boolean" } },
  dispose: { schema: version, resultSchema: { anyOf: [record({ status: { const: "disposed" } }), conflict] } },
};

// data 和 handoff 分别打包：只共享标识键，配对身份由每次装配独立创建。
const borrowPair = Symbol.for("@just-run/runtime/data.borrowPair");

export function checkBorrowPair(acquire: Action, release: Action) {
  // 普通第三方动作没有标记，仍由提供方执行引用校验。
  const pair = (action: Action): unknown => Object.getOwnPropertyDescriptor(action.default ?? action, borrowPair)?.value;
  if (pair(acquire) !== pair(release)) throw new Error("交接的 acquire 和 release 必须来自同一绑定");
}

// 只装配消费方要求的能力。管理动作不设共享键：一次 acquire 对应一份独立的释放责任。
export function dataPlugins<K extends DataOperation>(
  handlers: Partial<Record<DataOperation, Handler>>, required: readonly K[],
): Record<K, Action> {
  const operations = new Set<DataOperation>(required);
  if (operations.has("acquire") !== operations.has("release")) throw new Error("acquire 和 release 必须成对绑定");
  const actions: Record<string, Action> = {};
  for (const name of operations) {
    const run = handlers[name];
    if (typeof name !== "string" || !Object.hasOwn(contracts, name) || typeof run !== "function") {
      throw new Error("数据提供方缺少能力：" + name);
    }
    actions[name] = {
      ...structuredClone(contracts[name]),
      default(input, context) {
        if (!object(input)) throw new Error(name + "：需要对象参数");
        return run(input, context);
      },
    };
  }
  if (actions.acquire) {
    const pair = Symbol();
    Object.defineProperty(actions.acquire.default, borrowPair, { value: pair });
    Object.defineProperty(actions.release.default, borrowPair, { value: pair });
  }
  return actions;
}

function identity({ object, revision }: Version): Version {
  return { object, revision };
}

function release(leases: Leases, id: string) {
  leases.get(id)?.listener[Symbol.dispose]();
  return leases.delete(id);
}

function releaseAll(leases: Leases) {
  for (const id of leases.keys()) release(leases, id);
}

/** @internal 借用和增量视图共用同一标量边界，不能返回可变子对象。 */
export function readScalar(value: Json, path: readonly (string | number)[]): Scalar {
  for (const key of path) {
    if ((typeof key !== "string" && typeof key !== "number")
      || value === null || typeof value !== "object" || !Object.hasOwn(value, key)) {
      throw new Error("数据视图：路径不存在");
    }
    if (Array.isArray(value)) value = key === "length" ? value.length : value[Number(key)];
    else value = value[key];
  }
  if (value !== null && typeof value === "object") throw new Error("数据视图：请指定标量字段");
  return value;
}

// 一个实例管理一个逻辑对象。重建时更换 object，旧借用只保留原快照，不能转指新对象。
export function createMemoryData({
  schema: rule = true, onError = () => process.emitWarning("数据通知失败，请重新读取"),
}: { schema?: Action["schema"]; onError?: (error: unknown) => void } = {}) {
  const contract = { schema: schema(asJson(rule, "data.schema"), "data.schema") };
  validator(contract.schema, "data.schema");
  let events: ReturnType<typeof dataEvents.createEventStream> | undefined;
  const scopes = new Map<Leases, () => void>();
  let closed = false;
  let current: Snapshot | undefined;
  let change: Change = null;
  let sequence = 0;

  // 提交不等待监听者（监听者自己也可能要占用写动作的额度）。事件水位跨对象重建递增。
  function publish(signal: AbortSignal, next?: Snapshot, patch?: Fields) {
    // 准备阶段可能已取消。替换 current 是提交点，此后的取消不回滚已发布的修订。
    signal.throwIfAborted();
    current = next;
    if (!events) return;
    change = next ? identity(next) : null;
    if (change && patch) change.patch = patch;
    void events.emit("data", "current", ++sequence).catch(onError);
  }

  function save(signal: AbortSignal, base: Version, value: Json, patch?: Fields) {
    // 按完整 read 结果核对 JSON 预算；逐次合并的小 patch 也可能使整体越界。
    const copy = asJson({ ...base, value }, "data");
    if (!object(copy)) throw new Error("无效数据快照");
    validate(contract, "schema", copy.value, "data.value");
    publish(signal, { ...base, value: copy.value }, patch);
    return base;
  }

  function bind<K extends DataOperation>(required: readonly K[]) {
    if (closed) throw new Error("数据提供方已关闭");
    const leases: Leases = new Map();
    const subscriptions = new Set<() => void>();

    function checkOpen() {
      if (!scopes.has(leases)) throw new Error("数据绑定已关闭");
    }

    function latest(signal?: AbortSignal) {
      checkOpen();
      signal?.throwIfAborted();
      if (!current) throw new Error("数据对象不存在或已销毁");
      return current;
    }

    function resolve(ref: unknown) {
      checkOpen();
      if (!object(ref)) return;
      const { lease, object: id, revision } = ref;
      if (typeof lease !== "string") return;
      const snapshot = leases.get(lease)?.snapshot;
      if (snapshot && snapshot.object === id && snapshot.revision === revision) return lease;
    }

    function view(ref: unknown) {
      const lease = resolve(ref);
      if (!lease) throw new Error("数据引用失效或不属于当前绑定");
      // 不捕获快照或返回子对象，已取得的视图也会随借用结束而失效。
      return Object.freeze({
        get(...path: (string | number)[]): Scalar {
          const snapshot = leases.get(lease)?.snapshot;
          if (!snapshot) throw new Error("数据引用已失效");
          return readScalar(snapshot.value, path);
        },
      });
    }

    // 比较和发布之间没有异步边界，不依赖调用方是否共享调度器。
    function modify(input: Fields, operation: "write" | "update" | "dispose", signal: AbortSignal) {
      const prior = latest();
      if (prior.object !== input.object || prior.revision !== input.revision) {
        return { status: "conflict", current: identity(prior) };
      }
      if (operation === "dispose") {
        publish(signal);
        return { status: "disposed" };
      }
      const next = { object: prior.object, revision: prior.revision + 1 };
      if (operation === "write") return save(signal, next, input.value);
      if (!object(prior.value) || !object(input.patch)) throw new Error("update 只支持对象的顶层字段替换");
      return save(signal, next, { ...prior.value, ...input.patch }, input.patch);
    }

    const plugins: Record<K, Action> = dataPlugins({
      describe() {
        checkOpen();
        const revisions = new Set<Snapshot>();
        if (current) revisions.add(current);
        let held = 0;
        for (const scope of scopes.keys()) {
          held += scope.size;
          for (const { snapshot } of scope.values()) revisions.add(snapshot);
        }
        return {
          operations: [...operations], schema: structuredClone(contract.schema), lifetime: "instance",
          current: current ? identity(current) : null, leases: held, revisions: revisions.size,
        };
      },
      read: () => structuredClone(latest()),
      create({ value }, { signal }) {
        checkOpen();
        if (current) throw new Error("数据对象已存在");
        return save(signal, { object: randomUUID(), revision: 0 }, value);
      },
      write: (input, { signal }) => modify(input, "write", signal),
      update: (input, { signal }) => modify(input, "update", signal),
      dispose: (input, { signal }) => modify(input, "dispose", signal),
      acquire(input, { signal, discardSignal = signal }) {
        const snapshot = latest(signal);
        if (Object.hasOwn(input, "object") && (snapshot.object !== input.object || snapshot.revision !== input.revision)) {
          throw new Error("请求的修订已过期，请重新读取");
        }
        const lease = randomUUID();
        const listener = addAbortListener(discardSignal, () => release(leases, lease));
        leases.set(lease, { snapshot, listener });
        return { ...identity(snapshot), lease };
      },
      release(input) {
        const lease = resolve(input);
        return lease !== undefined && release(leases, lease);
      },
    }, required);
    const operations = Object.keys(plugins);
    function close() {
      scopes.delete(leases);
      releaseAll(leases);
      for (const stop of subscriptions) stop();
      subscriptions.clear();
    }
    scopes.set(leases, close);
    return {
      plugins, view,
      subscribe(listener: (notice: Change) => void | Promise<void>) {
        checkOpen();
        if (!operations.includes("read")) throw new Error("订阅数据变化需要 read 能力");
        events ??= dataEvents.createEventStream();
        const stop = events.listen("event", "data", "current", () => listener(structuredClone(change)));
        subscriptions.add(stop);
        return () => {
          subscriptions.delete(stop);
          stop();
        };
      },
      close,
    };
  }

  return {
    bind,
    close() {
      closed = true;
      for (const close of scopes.values()) close();
      events?.close();
      current = undefined;
      change = null;
    },
  };
}
