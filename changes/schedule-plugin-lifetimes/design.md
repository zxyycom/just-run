# Design

由装配环境共享同一协调方；受限实例启动前获配，实际释放后结算。

## Context

现有环境支持共享就绪与依赖逆序清理。无需为插件复用另起后台进程。

## Goals / Non-Goals

同一实例的长期占用只记一次，独立动作在同一资源池中申请本次增量。跨语言重写、全局安装和生产数据迁移不在本次范围。

## Decisions

### Intended Change

按[设计依据](../../docs/records/decisions/261219-account-for-instance-usage-separately.md)落实：复用已有票据与额度规则，按实例的实际使用期持有。不同消费者共享一份实例；动作的临时用量单独结算。

### Resulting Impacts

保持纯函数、无额度实例及外部借用的原有方式。实例停止与消费者退出有各自的清理边界。按[复杂度优先的验收规则](../../docs/development.md#核对工作量与性能)验证原契约与失败路径。

## Risks / Trade-offs

启动回滚和关闭失败必须保留未确认占用。不同独立打包入口要能互操作。

## Open Questions

无阻塞选择。策略性变化另行决策，极端负载优化由独立草案跟踪。
