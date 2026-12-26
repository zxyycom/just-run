# 一次调度变更，需要重新判断谁？

状态：已收束 · 更新：2026-12-23

## 起因

[托管任务控制](261223-hosted-task-control.md)把共同提交、一次选择和持续限制分开了。A 和 B 共用上传 W，暂停 A 后 B 仍允许 W 执行。既然 W 的许可没变，为什么还要重新检查它的所有下游？

维护者希望先按结果确定重写范围。范围大时从设计重新实现，旧版只按能力选用，既不因已有实现而保留结构，也不因重写而丢掉有价值的优化。

## 思路怎么变了

起初怀疑内核缺一份统一的“受影响对象”清单。小案例却表明，同一个变化至少有三种问法：

- **哪些事实必须保存？** A 已手动暂停，再加一份插队等待，即使当前许可没变，也得记住两个来源。否则重启后解除手动暂停就会误放行。
- **判断互等要读谁？** C 要登记时，顺着它缺的池找持有者。只等 C 的人未必影响 C；而[重放旧登记](../../../vendor/scheduler-core/docs/decisions/261223-reject-proven-wait-cycles.md)可能还要反查：单独归还 C 的原占用，能否放行另一张持有资源的票？
- **谁应该得到消息？** A 要 CPU 和 GPU，但还没接回。CPU 降额使 A 不能参与竞争，GPU 的实际用量没变，等待 GPU 的 B 却已有理由重试。反过来，通知 B 不等于 B 已获配，也不保证它还想申请。

三者若混成一张表，要么遗漏来源或通知，要么把每次局部操作都扩大到全部可达对象。[前期实验](../investigations/261223-study-dynamic-relation-costs.md)也发现，取下一项和列出全部原因有不同的计算成本。

## 结论与去向

`rewrite-scheduling-impacts` 保留[原票、队序与宿主交付分工](../decisions/261222-use-core-queue-for-hosted-admission.md)，按问题分别确定影响范围：

- **互等登记**：内核沿短缺池找能影响新申请的持有者。独立组可以跳过，共用紧缺池时仍可能查遍所有组。[等量转交给常驻票](../../../vendor/scheduler-core/docs/resources/state.md#诊断停滞)虽不改总用量，却可能堵住原本能自行归还的出口。
- **共享许可**：只改暂停来源时，内核[按最终许可传播](../../../vendor/scheduler-core/docs/decisions/261223-propagate-final-permissions.md)。B 仍支持按需工作 W，暂停 A 就查到 W 为止；最后一路许可消失，才继续查 W 的下游。JR 为实际变动的工作固定[控制顺序](../../testing/scheduling.md#验证保存和恢复)，使重启前后同样的操作得到相同快照。
- **重试通知**：仅因竞争被拒时，内核给出[本次拒绝的依据](../../../vendor/scheduler-core/docs/decisions/261223-explain-usage-retries.md)，JR 匹配变化并通知一次。GPU 余量 2，第一张票要 1 份，已能挡住增 2；第二张再要 1 份，才挡住增 1。撤掉第二张的申请后，[增 1 的动作应收到重试通知](../../testing/scheduling.md#选择准入场景)。实际获配仍看[再次尝试或排队的结果](../../../plugins/execution/docs/context.md#占用失败与接续)。

重议时，按[历史样本](../../development/performance.md#复核历史样本)对照局部访问节省与索引维护、改边和监听清理成本。改变同池通知范围或互等归因前，先看[边界样本](../../development/performance.md#何时重查调度策略)。[保存与恢复](../decisions/261219-checkpoint-host-state-with-deltas.md)单独评估。
