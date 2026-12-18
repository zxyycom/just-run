import { TriggerDriver, Triggers, type TriggerClock, type TriggerRecord } from "../../vendor/scheduler-core/src/triggers.ts";

type Kind = "observe" | "event" | "available";

// 上报水位属于来源和对象，新增或重订的监听者不能单独收到重放的旧序号。
export function advanceSequence(
  sequences: Map<string, number>, kind: "observe" | "event", source: string, object: string, sequence: number,
) {
  const key = JSON.stringify([kind, source, object]);
  if (sequence <= (sequences.get(key) ?? -1)) return false;
  sequences.set(key, sequence);
  return true;
}

// 实例拥有自己的索引。除共享额度变化需要通知全来源外，匹配只访问一个对象。
export function eventIndex<T>() {
  const sources = new Map<string, Map<string, Set<T>>>();
  return {
    clear() { sources.clear(); },
    add(kind: Kind, source: string, object: string, item: T) {
      const id = kind + ":" + source;
      const index = sources.get(id) ?? new Map<string, Set<T>>();
      sources.set(id, index);
      const entries = index.get(object) ?? new Set<T>();
      index.set(object, entries);
      entries.add(item);
      return () => {
        entries.delete(item);
        if (!entries.size) index.delete(object);
        if (!index.size) sources.delete(id);
      };
    },
    match(kind: Kind, source: string, object?: string): T[] {
      const index = sources.get(kind + ":" + source);
      if (!index) return [];
      return object === undefined ? [...index.values()].flatMap(group => [...group]) : [...index.get(object) ?? []];
    },
  };
}

type Filter = { source: string; object: string } & (
  | { below: number; reset: number }
  | { debounce?: number }
);
type Listener = (event: TriggerRecord & { value?: number }) => void | Promise<void>;

// 本地订阅的处理函数只活在当前环境中。长期订阅由宿主保存声明，而不是序列化闭包。
export function createEvents(onError: (error: unknown) => void, clock?: TriggerClock) {
  const index = eventIndex<(sequence: number, value?: number) => Promise<void>>();
  const subscriptions = new Map<string, () => void>();
  const sequences = new Map<string, number>();
  let closed = false;
  function unsubscribe(name: string) {
    const cancel = subscriptions.get(name);
    if (!cancel) return false;
    subscriptions.delete(name);
    cancel();
    return true;
  }
  async function publish(kind: "observe" | "event", source: string, object: string, sequence: number, value?: number) {
    if (closed) throw new Error("事件环境已关闭");
    if (!Number.isSafeInteger(sequence) || sequence < 0 || (kind === "observe" && !Number.isFinite(value))) {
      throw new Error("需要非负整数 sequence 和有效观测值");
    }
    const listeners = index.match(kind, source, object);
    if (!listeners.length || !advanceSequence(sequences, kind, source, object, sequence)) return;
    await Promise.all(listeners.map(send => send(sequence, value)));
  }
  return {
    subscribe(name: string, filter: Filter, listener: Listener) {
      if (closed) throw new Error("事件环境已关闭");
      if (subscriptions.has(name)) throw new Error("重复订阅：" + name);
      if (!filter.source.trim()) throw new Error("事件来源不能为空");
      const key = { rule: name, object: filter.object };
      const engine = new Triggers(["below" in filter
        ? { ...key, kind: "threshold", below: filter.below, reset: filter.reset }
        : { ...key, kind: "event", debounceMs: filter.debounce }]);
      let active = true;
      const driver = new TriggerDriver(now => {
        for (const record of engine.tick(now)) void Promise.resolve().then(() => {
          if (active) return listener(record);
        }).catch(onError);
      }, clock);
      const remove = index.add("below" in filter ? "observe" : "event", filter.source, key.object, async (version, value) => {
        if (!active) return;
        const records = engine.observe({ ...key, version, value, at: clock?.now() ?? Date.now() });
        driver.arm(engine.next());
        for (const record of records) await listener({ ...record, value });
      });
      subscriptions.set(name, () => { active = false; remove(); driver.close(); });
      return name;
    },
    unsubscribe,
    observe(source: string, object: string, sequence: number, value: number) {
      return publish("observe", source, object, sequence, value);
    },
    emit(source: string, object: string, sequence: number) {
      return publish("event", source, object, sequence);
    },
    close() {
      closed = true;
      for (const name of subscriptions.keys()) unsubscribe(name);
      sequences.clear();
    },
  };
}
