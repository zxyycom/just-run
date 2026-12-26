import { TriggerDriver, Triggers, type TriggerClock, type TriggerRecord } from "../../vendor/scheduler-core/src/triggers.ts";
import { createEventStream } from "./events.ts";

type Filter = { source: string; object: string } & (
  | { below: number; reset: number }
  | { debounce?: number }
);
type Listener = (event: TriggerRecord & { value?: number }) => void | Promise<void>;

// 本地订阅的处理函数只活在当前环境中。长期订阅由宿主保存声明，而不是序列化闭包。
export function createEvents(onError: (error: unknown) => void, clock?: TriggerClock) {
  const stream = createEventStream();
  const subscriptions = new Map<string, () => void>();
  let closed = false;
  function unsubscribe(name: string) {
    const cancel = subscriptions.get(name);
    if (!cancel) return false;
    subscriptions.delete(name);
    cancel();
    return true;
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
      const remove = stream.listen("below" in filter ? "observe" : "event", filter.source, key.object, async (version, value) => {
        const records = engine.observe({ ...key, version, value, at: clock?.now() ?? Date.now() });
        driver.arm(engine.next());
        for (const record of records) await listener({ ...record, value });
      });
      subscriptions.set(name, () => { active = false; remove(); driver.close(); });
      return name;
    },
    unsubscribe,
    observe: stream.observe,
    emit: stream.emit,
    close() {
      closed = true;
      for (const name of subscriptions.keys()) unsubscribe(name);
      stream.close();
    },
  };
}
