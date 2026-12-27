# Proposal

本计划把事件动作的服务协议交给 Service 客户端，保留 Events 和 Time 的独立入口。

## Why

[Events 动作](../../plugins/events/actions.ts)既解释 JR 输入，又决定把 `emit` 发成 `event`。
[Service 动作](../../plugins/service/actions.ts)也筛选同一组连接字段。改协议时容易漏改一处。

## Outcome

维护者只在 Service 调整管理操作和报文。调用方沿用原导入、清单和请求，按需选择进程内投递、到点回调或向已有服务上报。

## Scope

### Intended Change

只收拢 `subscribe`、`unsubscribe`、`observe`、`emit` 的连接与通信适配。JR 取值留在 Events，不重组包，不改托管规则和调度内核。

### Resulting Impacts

核对源码可选依赖、Runtime 按需加载和随版动作的打包内容。同步受影响插件的清单与用法，保留权限、取消和回执语义。

## Success Criteria

- 无 Service 和内核时，Events 能投递去重，Time 能计算下次时刻。本地触发器需要触发规则，不加载服务和准入队列。
- 原动作仍可订阅、退订、采样和发事件。核对实际批次，区分拒绝、重复上报与成功触发。
- 源码、随版动作和独立 Runtime 包分别在仓库外可用。受影响的核心插件有可核对的入口说明，不为说明增加动作。

## Affected Owners

- [Events](../../plugins/events/README.md) 与 [Time](../../plugins/time/README.md)：本地能力与 JR 动作。
- [Service](../../plugins/service/README.md)：客户端和[托管订阅](../../plugins/service/docs/operations/events.md)。
- [Runtime](../../plugins/runtime/README.md)：应用入口和[独立库消费](../../docs/testing/runtime.md#打包和消费-node-库)。
- [随版资源](../../scripts/resources.ts)：打包动作及其依赖。
