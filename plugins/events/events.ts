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

// 按来源、对象投递当前进程的观测和事件。需要阈值、复位或静默窗口时由订阅方接入触发规则。
export function createEventStream() {
  type Send = (sequence: number, value?: number) => void | Promise<void>;
  const index = eventIndex<Send>();
  const sequences = new Map<string, number>();
  let closed = false;
  async function publish(kind: "observe" | "event", source: string, object: string, sequence: number, value?: number) {
    if (closed) throw new Error("事件环境已关闭");
    if (!Number.isSafeInteger(sequence) || sequence < 0 || (kind === "observe" && !Number.isFinite(value))) {
      throw new Error("需要非负整数 sequence 和有效观测值");
    }
    const listeners = index.match(kind, source, object);
    if (!listeners.length || !advanceSequence(sequences, kind, source, object, sequence)) return;
    await Promise.all(listeners.map(async send => send(sequence, value)));
  }
  return {
    listen(kind: "observe" | "event", source: string, object: string, send: Send) {
      if (closed) throw new Error("事件环境已关闭");
      let active = true;
      const remove = index.add(kind, source, object, (sequence, value) => {
        if (active && !closed) return send(sequence, value);
      });
      return () => {
        if (!active) return;
        active = false;
        remove();
      };
    },
    observe(source: string, object: string, sequence: number, value: number) {
      return publish("observe", source, object, sequence, value);
    },
    emit(source: string, object: string, sequence: number) {
      return publish("event", source, object, sequence);
    },
    close() {
      closed = true;
      index.clear();
      sequences.clear();
    },
  };
}
