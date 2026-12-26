# 投递观测值和事件

只把消息送给当前进程的监听者，用 `createEventStream`。要在余额跌破阈值时执行一次回调，用[本地触发规则](../runtime/README.md#本地事件和计时)。要让服务在上报后提交新请求，用[事件动作](#向已有服务上报)。

## 在进程内监听

用 Node.js 24.18+ 在源码目录 `plugins/events/` 运行：

```sh
node --input-type=module <<'JS'
import { createEventStream } from "@just-run/events";

const stream = createEventStream();
const stop = stream.listen("observe", "balance", "account", (sequence, value) => {
  console.log(sequence, value);
});
try {
  await stream.observe("balance", "account", 1, 19);
  await stream.observe("balance", "account", 1, 50);
} finally {
  stop();
  stream.close();
}
JS
```

只输出 `1 19`。有匹配的监听者时，按类型、来源和对象记住已投递的序号。第二次仍是 `1`，即使值不同也会跳过。把序号改为 `2`，就能再看到 `2 50`。

无数值事件用 `listen("event", …)` 和 `emit(来源, 对象, 序号)`。需要阈值、复位或防抖时，源码包的 `@just-run/events/triggers` 提供 `createEvents`，这个入口使用调度内核。

## 向已有服务上报

按[随版路径](../README.md#组合随版工具动作)将 `plugins/events/jr.yaml` 绑定为 `events`。运行 `global-jr show observe --from events --kind action --in .` 核对上报字段，查询本身不会上报。

- 上报方用 `observe` 发送数值，`value` 也可调用[只读采样动作](../../docs/hosting/events.md#从请求上报)。无数值时用 `emit`。身份须获准上报对应来源和对象。
- 管理员用 `subscribe` 和 `unsubscribe` [管理持久订阅](../../docs/hosting/events.md#订阅和上报)。从源码调用这组客户端动作时，Events 还需能导入 `@just-run/service/client`。
