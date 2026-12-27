# Design

Events 解释 JR 输入，Service 客户端组装管理请求，宿主决定何时产生批次。

## Context

- [事件流](../../plugins/events/events.ts)按类型、来源和对象记序号；[时间函数](../../plugins/time/time.ts)计算并校验下一时刻。两个包根均不加载内核。
- [Runtime](../../plugins/runtime/optional.cts)按需加载两包的 `/triggers`；[数据订阅](../../plugins/runtime/data-events.cts)只用普通事件流。
- Service 是 [Events 的可选 peer](../../plugins/events/package.json)，但源码动作需要 `@just-run/service/client`。

## Goals / Non-Goals

让动作名和协议可分别维护。保持[触发与准入分离](../../docs/records/decisions/261218-separate-subscriptions-from-admission.md)。
不合并本地回调与持久订阅，不改快照或内核子模块指针。

## Decisions

### Intended Change

1. [Events 四个动作](../../plugins/events/jr.yaml)都传递 `ctx.signal`。
   `subscribe.request` 原样交给宿主，`observe.value` 由调用方用 `ctx.get` 采样。
2. 复用 [Service 客户端](../../plugins/service/client.ts)的 `openClient` 和 `manage`。与 Service 动作共用连接字段筛选；缺少专用操作时只补事件映射，不另建通道。
3. 客户端把 `emit` 映射到 `event`，只发 `source`、`object`、`sequence`；`observe` 另带采样值。通信层不解释 JR 槽位。

### Resulting Impacts

- [只连已有服务](../../plugins/service/docs/requests/actions.md#客户端动作的输入和回执)，不启动实例或读本机管理密钥。
  `config` 与 `connect` 互斥，保留 `tokenEnv`。
- 成功时订阅和退订返回 `{id: name}`，上报返回 `{accepted: true}`，不透传管理视图。失败或取消不报成功、不重发。
- [服务端](../../plugins/service/server.ts)核权，[宿主](../../plugins/service/host/host.ts)保存订阅、序号和批次后才派发。上报成功不等于规则命中。
- 保留 [Time 的只读 after](../../plugins/time/jr.yaml)、两包根和触发器导出。随版仍从 `plugins/events/` 和 `plugins/time/` 绑定，无需另装 Service。

## Risks / Trade-offs

[按地址客户端](../../plugins/service/remote/remote.ts)只负责普通提交、查询和等待。为消除包间双向引用而把管理操作移入它，会给普通调用引入实例依赖。
同仓链接和打包内联会掩盖缺项，须[按入口分验](../../docs/records/decisions/261226-verify-independence-per-entry.md)。

## Open Questions

无。
