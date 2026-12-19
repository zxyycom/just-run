# Design

复用内核准入规则，提供按票据申请完整目标占用和按编号退出等待的入口。

## Context

旧调度路径按阻塞池通知调用方重试，初次任务有独立的就绪索引。

## Goals / Non-Goals

让显式排队与初次派发共同竞争，立即调整只取得当轮余量。跨语言重写、全局安装和生产数据迁移不在本次范围。

## Decisions

### Intended Change

按[设计依据](../../docs/records/decisions/261219-prioritize-queued-resource-requests.md)落实：动态排队继承优先级，同级按登记先后选择；成功即提交占用。纯减少直接执行，替换按净增加判断，拒绝时保留原有占用。暂不预留不足以满足队首的零散份额。

### Resulting Impacts

保留 setUsage 的同步尝试和 wait 的通知契约。超限、余量不足、暂停及已获配分别处理。按[复杂度优先的验收规则](../../docs/development.md#核对工作量与性能)验证原契约与失败路径。

## Risks / Trade-offs

区分真正减少的重试和被移入内核的重扫。容量调整按[获配边界](../../docs/records/decisions/261219-apply-capacity-at-admission.md)处理，旧零上限用法显式迁移。

## Open Questions

无阻塞选择。策略性变化另行决策，极端负载优化由独立草案跟踪。
