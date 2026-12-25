import { schema, validate, validator } from "@just-run/contracts/schema";
import { asJson } from "@just-run/contracts/bindings";
import { object } from "@just-run/contracts";
import { checkBorrowPair, readScalar, type createMemoryData } from "./data.ts";
import { createRuntime, type Action, type Json } from "./runtime.ts";

type Binding = ReturnType<ReturnType<typeof createMemoryData>["bind"]>;
type View = ReturnType<Binding["view"]>;
export type HandoffVersion = { object: string; revision: number };
type Snapshot = HandoffVersion & { value: Json };
type Patch = HandoffVersion & { patch: Record<string, Json> };
type Update = "initial" | "patch" | "resync" | "unchanged";
export type HandoffMode = "value" | "borrow" | "delta";
export type HandoffSource = Partial<Pick<Binding, "view" | "subscribe">> & {
  plugins: Partial<Binding["plugins"]>;
  scope: string;
  offer: readonly HandoffMode[];
};
export interface HandoffRequest {
  scope: string;
  accept: readonly HandoffMode[];
  consistency?: "once" | "fixed" | "latest" | "changes";
  isolation?: "copy" | "readonly";
  require?: HandoffMode;
  /** 仅双方也允许 value 时，增量缺口可用同一对象的完整快照补齐。 */
  resync?: boolean;
  schema?: Action["schema"];
}
export type Delivery = HandoffVersion & View & (
  | { mode: "value"; value: Json }
  | { mode: "borrow" }
  | { mode: "delta"; update: Update }
);
export interface Handoff {
  readonly mode: HandoffMode;
  readonly reason: string;
  /** fixed 必须指定目标修订。视图在回调结束时失效，普通值可独立保留。 */
  use<T>(consume: (data: Delivery) => T | Promise<T>, at?: HandoffVersion): Promise<T>;
  close(): Promise<void>;
}

const priority: Record<NonNullable<HandoffRequest["consistency"]>, HandoffMode[]> = {
  once: ["value", "borrow"], fixed: ["borrow", "value"], latest: ["value", "delta"], changes: ["delta"],
};

function select(source: HandoffSource, request: HandoffRequest) {
  const { scope, accept, require, consistency = "once", isolation = "readonly", resync = false } = request;
  const { offer, plugins } = source;
  if (typeof scope !== "string" || !scope.trim() || scope !== source.scope) throw new Error("交接范围不匹配");
  if (!object(plugins) || !Array.isArray(offer) || !Array.isArray(accept)
    || typeof consistency !== "string" || !Object.hasOwn(priority, consistency)
    || !["copy", "readonly"].includes(isolation) || typeof resync !== "boolean") {
    throw new Error("交接声明无效：检查 offer、accept、一致性、隔离及 resync");
  }
  type Selection = { plugins: Record<string, Action> } & (
    | { mode: "borrow"; view: Binding["view"] }
    | { mode: "value" }
    | { mode: "delta"; subscribe: Binding["subscribe"] }
  );
  function connect(mode: HandoffMode): Selection | string {
    if (!priority[consistency].includes(mode)) return "不符合一致性 " + consistency;
    if (!offer.includes(mode)) return "提供方未声明";
    if (!accept.includes(mode)) return "消费方不接受";
    if (mode !== "value" && isolation === "copy") return "要求独立副本";
    if (mode === "borrow") {
      if (request.schema !== undefined && request.schema !== true) return "只读视图不能校验完整 schema";
      const { acquire, release } = plugins;
      const { view } = source;
      if (!acquire || !release || typeof view !== "function") return "缺少 acquire/release/view";
      checkBorrowPair(acquire, release);
      return { mode, plugins: { acquire, release }, view };
    }
    const { read } = plugins;
    if (!read) return "缺少 read";
    if (mode === "value") return { mode, plugins: { read } };
    const { describe } = plugins;
    const { subscribe } = source;
    if (!describe || typeof subscribe !== "function") return "缺少 describe/subscribe";
    if (resync && !(offer.includes("value") && accept.includes("value"))) return "重同步需要双方允许 value";
    return { mode, plugins: { read, describe }, subscribe };
  }
  const reasons = [];
  for (const mode of require === undefined ? priority[consistency] : [require]) {
    const selected = connect(mode);
    if (typeof selected !== "string") {
      reasons.push((require ? "显式指定 " : "") + mode + "：双方允许，满足 " + consistency + " / " + isolation);
      return { ...selected, reason: reasons.join("；"), consistency, resync };
    }
    reasons.push(mode + "：" + selected);
  }
  throw new Error("无兼容交接：" + reasons.join("；"));
}

function version(input: unknown, at?: HandoffVersion): HandoffVersion {
  const { object: id, revision } = object(input) ? input : {};
  if (typeof id !== "string" || !id || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("交接需要有效的 object 和 revision");
  }
  if (at && (at.object !== id || at.revision !== revision)) {
    throw new Error("交接对象不匹配或修订已过期");
  }
  return { object: id, revision };
}

/** 仅装配同一 JS 环境内的读操作。绑定及提供方仍由调用者持有。 */
export function createHandoff(source: HandoffSource, request: HandoffRequest): Handoff {
  const selected = select(source, request);
  const { mode, reason, consistency, resync } = selected;
  const { schema: rule = true } = request;
  const contract = { schema: schema(asJson(rule, "handoff.schema"), "handoff.schema") };
  validator(contract.schema, "handoff.schema");
  const jr = createRuntime({ plugins: selected.plugins });
  let closed = false, busy = false;
  let stop: (() => void) | undefined;
  let local: Snapshot | undefined;
  let pendingRevision = 0;
  const pending = new Map<string, Json>();
  let reading: Patch[] | undefined;

  async function snapshot(at?: HandoffVersion): Promise<Snapshot> {
    const data = await jr.call("read", {});
    const id = version(data, at);
    if (!object(data) || !Object.hasOwn(data, "value")) throw new Error("交接快照缺少 value");
    validate(contract, "schema", data.value, "handoff.value");
    return { ...id, value: data.value };
  }

  // data.update 只替换顶层字段，修订 r 的基准为同一对象的 r-1。
  // 两次消费之间只保留每个键的最后一次替换；缺报、整表替换都不能跨过去。
  function merge(change: Patch) {
    if (!local || change.object !== local.object || change.revision !== pendingRevision + 1) return;
    for (const [key, value] of Object.entries(change.patch)) pending.set(key, value);
    pendingRevision = change.revision;
  }

  const notice: Parameters<Binding["subscribe"]>[0] = change => {
    if (!change || change.patch === undefined) return;
    // 适配器可能留存并改写通知。入队前只复制变化项，绝不让外部对象成为本地基准的一部分。
    const patch = asJson(change.patch, "handoff.patch");
    if (!object(patch)) throw new Error("handoff.patch 需要对象");
    const owned = { ...version(change), patch };
    if (reading) reading.push(owned);
    else merge(owned);
  };

  // 保留受影响的键而不是复制整表。校验拒绝时，基准值和修订必须一起保持不变。
  function apply(value: Record<string, Json>) {
    const prior = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, next] of pending) {
      if (contract.schema !== true) prior.set(key, Object.getOwnPropertyDescriptor(value, key));
      Object.defineProperty(value, key, { value: next, enumerable: true, configurable: true, writable: true });
    }
    try {
      validate(contract, "schema", value, "handoff.value");
    } catch (error) {
      for (const [key, saved] of prior) {
        if (saved) Object.defineProperty(value, key, saved);
        else delete value[key];
      }
      throw error;
    }
    pending.clear();
  }

  async function advance(subscribe: Binding["subscribe"], at?: HandoffVersion): Promise<{ data: Snapshot; update: Update }> {
    // 读动作返回前可能已发布下一修订。先按本次读到的水位交付，再衔接其后的通知。
    const queue: Patch[] = [];
    reading = queue;
    let next = 0;
    try {
      stop ??= subscribe(notice);
      let target = at;
      if (local) {
        // 即使最后一次通知丢失或绑定已关闭，也不能仅凭本地缓存承诺最新。
        const info = await jr.call("describe", {});
        if (!object(info) || info.current === null) throw new Error("增量对象不存在或已销毁");
        target = version(info.current, at);
        if (target.object !== local.object || target.revision < local.revision) throw new Error("增量对象已更换或修订过期");
        if (target.revision === local.revision) return { data: local, update: "unchanged" };
        while (next < queue.length && queue[next].revision <= target.revision) merge(queue[next++]);
        if (pendingRevision === target.revision && object(local.value)) {
          apply(local.value);
          local.revision = target.revision;
          return { data: local, update: "patch" };
        }
        if (!resync) throw new Error("增量缺口：未允许重同步快照");
      }
      const update = local ? "resync" : "initial";
      local = await snapshot(target);
      pendingRevision = local.revision;
      pending.clear();
      return { data: local, update };
    } finally {
      reading = undefined;
      for (; next < queue.length; next++) merge(queue[next]);
    }
  }

  return {
    mode, reason,
    async use(consume, at) {
      if (closed || busy) throw new Error(closed ? "交接已关闭" : "上一次交接尚未结束");
      if (typeof consume !== "function") throw new Error("交接需要消费函数");
      if (object(at) && "lease" in at) throw new Error("交接目标只接受修订，不接受借用引用");
      const target = at !== undefined || consistency === "fixed" ? version(at) : undefined;
      busy = true;
      let data: Snapshot | undefined;
      try {
        if (mode === "borrow") {
          const ref = await jr.call("acquire", target ?? {});
          let borrowed: View | undefined;
          let failure: { cause: unknown } | undefined;
          try {
            const id = version(ref, target);
            const { view } = selected;
            borrowed = view(ref);
            return await consume({ mode, ...id, get(...path) {
              if (!borrowed) throw new Error("交接视图已失效");
              return borrowed.get(...path);
            } });
          } catch (cause) {
            failure = { cause };
            throw cause;
          } finally {
            borrowed = undefined;
            try {
              if (!await jr.call("release", ref)) throw new Error("交接引用已失效或不属于当前绑定");
            } catch (error) {
              if (failure) throw new AggregateError([failure.cause, error], "交接与释放均失败");
              throw error;
            }
          }
        }
        const next = mode === "delta" ? await advance(selected.subscribe, target)
          : { data: await snapshot(target), update: undefined };
        data = next.data;
        const get: View["get"] = (...path) => {
          if (!data) throw new Error("交接视图已失效");
          return readScalar(data.value, path);
        };
        const id = { object: data.object, revision: data.revision };
        return await consume(next.update ? { mode: "delta", ...id, get, update: next.update }
          : { mode: "value", ...id, get, value: data.value });
      } finally {
        data = undefined;
        busy = false;
      }
    },
    async close() {
      if (busy) throw new Error("上一次交接尚未结束");
      closed = true;
      stop?.();
      stop = undefined;
      local = undefined;
      pending.clear();
      await jr.close();
    },
  };
}
