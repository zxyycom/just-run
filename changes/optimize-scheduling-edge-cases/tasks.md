# Tasks

先用小反例定位，再按根因修复，分别验收内核与 JR。[调查结果](resources/findings.md)区分已经修复的问题、仍可复现的成本和需要另行判断的策略。

## Readiness

- [x] 0.1 以 JR `e3b7aa2` 和内核 `25549dd` 为首轮基线，核对申请、补位和占用契约，记录可重复轨迹、模型边界和计数口径。

## Implementation

- [x] 1.1 内核按[可证实的互等路径](resources/findings.md#互等登记与诊断)区分互等和受牵连，核对新增环、混合池、容量变化、拒绝无副作用和既有增量回放。另记[非穷举边界](resources/findings.md#六票反例)。
- [x] 1.2 JR 在[接回前解除队列保护](resources/findings.md#接回前的补位)后推进排队和立即尝试，验证解除前不越过、不预扣，结束后无遗留。
- [x] 1.3 按可满足的需求档[唤醒候选](resources/findings.md#候选检查)，核对最低档撤销、同档汇合、改序和普通单池准入。
- [x] 1.4 减少[关系编辑](resources/findings.md#关系编辑)的重复复制，核对批量与逐次、失败回滚、过期预演、恢复和正反查。
- [x] 1.5 核对[常驻票与独立组登记](resources/locality.md)、[监听清理](resources/listeners.md)与[快照和连续增量恢复](resources/history.md)的工作量，分开记录必要访问和额外维护。行为对照见[回收与恢复](resources/findings.md#回收与恢复对照)。

## Verification

- [x] 2.1 [复跑首批小模型和成本探针](resources/findings.md#复跑与判读)，记录前后计数、建索引与更新成本、仍有的放大路径和适用边界。
- [x] 2.2 复核首批文档、决策、源码和测试，核对内核提交、JR 子模块引用、[工作流与门禁](resources/findings.md#工作流与门禁)。
- [x] 2.3 对照[场景清单](resources/scenarios.md)核对全部证据和后续选择，按[项目知识维护](../../docs/development/knowledge-maintenance.md)交接仍有独立复核价值的调查结论及重新评估条件。
