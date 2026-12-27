# 投递观测值和事件

只在当前进程投递，用 [`createEventStream`](#在进程内监听)。要让服务在上报后执行任务，用下方的客户端动作投递，由[服务端规则](../service/docs/operations/events.md)决定何时提交新请求。

## 向已有服务上报

按[随版路径](../README.md#组合随版工具动作)将 `plugins/events/jr.yaml` 绑定为 `events`。运行 `global-jr show observe --from events --kind action --in .` 核对上报字段，查询本身不会上报。

四个动作只连接已有服务，沿用 [Service 的连接和令牌参数](../service/docs/requests/actions.md#客户端动作的输入和回执)。随版动作已包含客户端；从源码调用时，Events 需能导入 `@just-run/service/client`。

- **上报方**：用 `observe` 发送数值，无数值时用 `emit`（对应终端的 `event`）。只上报获准的 `source` 和 `object`，按类型、来源和对象递增 `sequence`。
- **管理员**：用 `subscribe` 注册[持久订阅](../service/docs/operations/events.md#订阅和上报)，用 `unsubscribe` 按名称取消。注册时原样提交 `request`，由服务在规则触发后执行。两者返回的 `id` 是订阅名，不是批次提交号。

### 用只读动作采样上报

沿用[监测项目](../service/docs/operations/attachments.md#接入监测项目试跑余额提醒)的工作目录。确认管理员已启用 `watch` 并[授权上报 `balance/demo`](../service/docs/operations/instances.md#为监测项目授权上报)。
在 `monitor/` 旁的 `jr.yaml` 中绑定两个动作来源。下例将完整发行版的 `plugins/events/` 整目录复制到工作目录的同名路径；已有 `events` 绑定时只加 `sample`：

```yaml
plugins:
  events: ./plugins/events/jr.yaml
  sample: {module: ./monitor/account.mjs#check, readOnly: true}
```

`value` 可直接传数值，也可像下例一样在调用方用 `sample` 取得 `30`。采样失败时不发送观测。

上报方在调用进程中注入 `JR_REPORT`，按实际地址准备 `report.yaml`。示例接在 `monitor/observe.yaml` 的序号 1 之后；若已报过序号 2，改用更大序号。

```yaml
run:
  $events.observe:
    connect: 127.0.0.1:7310
    tokenEnv: JR_REPORT
    source: balance
    object: demo
    sequence: 2
    value: {$sample: 30}
```

用 `global-jr preview report.yaml` 核对 `action` 为 `events.observe`、`input.value` 为 `{$sample: 30}`。
确认后执行 `global-jr run report.yaml`。

`observe` 和 `emit` 返回 `{accepted: true}` 只表示服务处理了上报，重复序号不会产生新批次。等待回执时取消，动作不会自动重发，服务仍可能已收到上报。由管理员[核对阈值复位和下一次提醒](../service/docs/operations/events.md#从请求上报)。

## 在进程内监听

只用 `@just-run/events` 投递时，无需 Service 或调度内核。用 Node.js 24.18+ 在源码目录 `plugins/events/` 运行：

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

无数值事件用 `listen("event", …)` 和 `emit(来源, 对象, 序号)`。阈值、复位或防抖用 [`createEvents`](../runtime/README.md#本地事件和计时)，源码入口 `@just-run/events/triggers` 需要调度内核。
