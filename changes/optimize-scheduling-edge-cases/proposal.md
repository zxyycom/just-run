# Proposal

本计划用小规模反例排查极端调度场景，按现有契约修复错误、减少重复工作，并为策略取舍提供依据。

## Why

同样是队首一直等，有时可用份额从未凑齐，有时是资源互等、回收未确认或重复检查拖慢了派发。只看已完成任务的耗时，会漏掉一直没有进展的请求。

## Outcome

维护者能复现每个发现，区分契约错误、工作量异常、策略代价和外部阻塞。按现有契约修复的问题有实现、回归用例和前后对照；需改变公平性、兼容性或外部承诺的方案有影响分析和重新评估条件。

## Scope

### Intended Change

首批处理互等误拒与漏拒、接回前队列保护解除后漏唤醒、重复检查候选和复制关系集合。第二轮沿[场景清单](resources/scenarios.md)区分独立组登记、同池重试、闲置票和保存恢复的成本，为重写范围提供证据。

### Resulting Impacts

- 内核登记、预演与诊断共用互等判据，恢复仍接受旧版能写出的有效 v2 增量。分别验证内核版本和 JR 引用。
- JR 在接收方未就绪时保留应有的队列保护，解除后即使实际占用不变也能补位。核对排队和立即尝试两条路径。
- 计入新索引和预演暂存的维护成本。保持队序、许可、提交原子性、持久化格式及现有补位和回收规则。

## Success Criteria

- 覆盖[场景清单](resources/scenarios.md)中的争用、互等、配置变化、撤销竞争、长期占用与恢复，并保留普通负载对照。记录实际运行与仅有模型推演的区别。
- 每个发现给出可复现序列、预期与实际行为、根因和影响范围。记录未完成项、受影响的无关工作及停止输入后的结果。
- [性能对照](../../docs/development/guide.md#核对工作量与性能)固定规模、改变结构，指出重复的操作、触发条件和可避免的工作量。用递增小样本核对增长规律，区分实测和外推。
- 修复有能拦住原问题的回归；保留现状、继续采样或另立改动时给出理由和重新评估条件。

## Affected Owners

- [内核准入与等待](../../vendor/scheduler-core/docs/resources/state.md)、[位置关系](../../vendor/scheduler-core/docs/resources/relations.md)和[内核工作流](../../vendor/scheduler-core/workflows/README.md)。
- JR [动作占用](../../docs/plugins/usage.md)、[额度诊断](../../docs/hosting/limits.md)、[调度适配](../../src/scheduler.ts)、[接回测试](../../tests/scheduling/quota-usage.test.ts)与[保存和恢复验证](../../docs/testing/scheduling.md#验证保存和恢复)。
