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

## 验收记录

Linux x64、Node 24.18.0 / 26.8.2、pnpm 11.9.0、Bun 1.4.4。沿用[触发职责](../../docs/records/decisions/261218-separate-subscriptions-from-admission.md)，未增依赖或改锁。

- **源码**：在库外按锁离线恢复并核实 12 条客户端链接；事件流和时间计算无需 Service 或内核。复跑 README。
  独立 Runtime、事件、回环、Remote 和宿主触发测试 30 项全过。四动作只传所需字段；订阅请求不提前执行，采样失败和连接冲突不发请求，等待取消不重发。
- **临时服务**：`node tests/service/events.integration.ts` 覆盖重启后只触发 19、17，越权 403，退订后 404。同序号事件和观测各命中一次，重复上报后仍是 6 个批次。
- **随版客户端**：`bun run build` 后对完整构建、仅复制 CLI 与 Events 和 Time 的独立目录各复跑事件专项。两次都通过，宿主为源码服务。
  独立 CLI 的 `show` 确认 after 只读，`run` 对 at=11、delay=5 返回 nextAt=16。
- **库与门禁**：`node tests/service/embed-runtime.integration.ts` 类型、事件、计时和续查通过。`bun run gate` 8 项通过，4 项未选；完整组合再跑全域。未操作实际服务。
