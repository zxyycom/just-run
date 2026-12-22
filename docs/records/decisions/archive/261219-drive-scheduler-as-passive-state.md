---
title: 由宿主驱动被动、确定的调度状态机
id: 261219-drive-scheduler-as-passive-state
status: archived
alignment: aligned
createdAt: 2026-12-19T02:26:15Z
purpose: 让本地与常驻宿主按同一套资源约束和优先级作出可核对的准入决定
background: 调度内核看不到外部工作是否结束，策略选择和释放结果需要有明确来源
decision: 宿主串行输入变更，内核判定准入并记录占用，插件和宿主负责实际执行与回收
tags:
  - hosting
  - just-run
  - scheduling
relations: []
---

## 目的

让本地应用和常驻服务用相同的调度规则核对谁能执行、占用了什么、何时能够归还。

## 背景

容量不足只说明暂时无法分配。模型可能闲置，也可能仍在处理请求；只有持有实例的组件知道能否关闭。若内核根据空闲时间自行记账，卸载失败时就可能把同一份显存分给两方。

## 决策

- 采用: JR 将调度核心定位为**一个被动驱动、支持资源约束和优先级选择的确定性状态机**。宿主串行提交状态变化，可以并行执行获准的工作。内核依据[声明的约束与优先级](../../../../vendor/scheduler-core/docs/decisions/archive/261215-select-by-declared-constraints.md)判断准入，记录票据、占用和结算结果。
- 确定性针对调度结果：初始状态、有序输入及外部策略选择相同，准入次序与占用变化相同。独立执行可以产生不同票据身份；恢复时按[已提交的增量](../../../../vendor/scheduler-core/docs/decisions/261214-return-state-deltas-to-host.md)沿用原身份，不重新选择。
- [时间和事件插件](../261218-separate-subscriptions-from-admission.md)负责唤醒与递送。主动回收由外部策略决定，[实例管理方](../261218-manage-instance-lifetimes-by-environment.md)执行释放。宿主确认释放后才提交归还；回收失败或结果未明时保留占用。内核不主动要求回收、停业务或清理历史。
