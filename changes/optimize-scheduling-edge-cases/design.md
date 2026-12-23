# Design

用同一条操作序列核对调度结果和工作量，在掌握相关状态的组件中修复问题。

## Context

[内核](../../vendor/scheduler-core/README.md)决定哪些申请能获配、按什么顺序记账。[JR](../../docs/records/decisions/261222-use-core-queue-for-hosted-admission.md)知道接收方是否就绪，负责驱动准入、通知[动作](../../docs/plugins/usage.md#占用失败与接续)和确认外部释放。接回前，某份申请可能占据本轮的分配机会，却尚未增加实际占用。

## Goals / Non-Goals

修复能用小反例证实的错误，减少同等结果下的重复工作。大额申请饥饿用来检验补位策略的代价；预留额度、主动抢占、改变恢复协议或更换实现语言都需要独立依据。

## Decisions

### Intended Change

按[场景与判据](resources/scenarios.md)复现，先确定申请是从未满足条件、满足后未获配、已获配未收到通知，还是仍等外部工作完成。首批按以下分工处理：

| 问题 | 处理方式 |
| --- | --- |
| 内核：互等误拒和漏拒 | 模拟可完成者归还后，只在仍短缺的池上按持有量找[跨票往返路径](../../vendor/scheduler-core/docs/decisions/261223-reject-proven-wait-cycles.md)。单向依赖允许排队；同时缺多池时，归还一池后仍受阻也可能存在互等 |
| JR：接回前漏唤醒 | 立即尝试仅因队列保护受阻时，在保护解除后通知重试。暂停可能让排队项补位，JR 也要重新驱动准入 |
| 内核：整池重查 | 按池索引非空需求档。余量决定哪些档回到候选堆，队序决定谁先获配 |
| 内核：关系编辑重复复制 | 预演只暂存本次改动的索引成员，验证通过后共同更新正反两端 |

### Resulting Impacts

- 内核用多池、不同持有量和仍有余量的对照核对登记、预演和诊断。拒绝保持原票不变；[重放](../../vendor/scheduler-core/docs/resources/state.md#快照与分支)保留旧版接受的有效 v2 登记。
- JR 用实际动作分别核对排队与立即尝试的执行次数、共享关系和原单恢复。外部释放失败时保留占用，等宿主确认释放后再回收。
- 在同一有序输入下核对获配顺序、记账、关系许可和提交原子性。分开记录必要输出、额外访问、累计复制和同时存活的空间，计入索引创建、更新与清理。需要判断实际收益时再补测耗时与内存。
- 实际反馈只保留必要的脱敏规模、到达次序与等待分布。能用合成序列复现时，优先交付合成用例。

## Risks / Trade-offs

有限等待只给出时长下界。证明可能一直等待，须给出可持续重复的状态与输入条件。改变获配顺序或回收时机的方案要单独比较受益方和代价；提高吞吐时仍需排查重复获配和无关资源受阻。

## Open Questions

- 哪些调用方需要找全[六票反例](resources/findings.md#六票反例)中的替代组合？若确有需求，先比较按需诊断的成本。
- 哪些实际负载有明确的等待、内存或恢复预算？若正确性不受影响，是否值得以降低其他请求吞吐或增加常驻内存为代价改善尾部表现？

## Implementation Observations

[首批对照](resources/findings.md#复跑与判读)确认了上述四类问题。独立的六票检查仍能复现归因边界。

第二轮在[独立组登记](resources/locality.md)和[同池重试](resources/findings.md#同池重试)中分别找到平方级的重复计算与动作重试，二者不能用同一个计数器衡量。[监听](resources/listeners.md)未随无关票累积。[保存与恢复](resources/history.md)的额外访问在快照构造、比较与行重放，终态只建一次内核索引。后续范围见[影响传播讨论](../../docs/records/issue-drafts/261223-scheduling-impacts.md)。

已按[七类场景](resources/scenarios.md#复核结果与重新评估条件)核对复现入口与重议条件。在隔离目录取 JR `f5565c3` 和内核 `219cf0d`，Linux x86_64、Node 26.8.2 下从 `resources/` 分别运行 `node <脚本>.ts`：`wait-chain`、`rings`、`admission`、`copies`、`locality`、`listeners`、`history` 均通过。长期入口见[工作量与重议条件](../../docs/development/performance.md#何时重查调度策略)。独立组登记由 `rewrite-scheduling-impacts` 接手；更强的替代组合穷举、同池重试策略和存储重写各有独立的采用条件。
