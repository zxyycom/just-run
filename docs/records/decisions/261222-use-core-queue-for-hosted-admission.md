---
title: 托管准入只使用内核队列，显式区分改序与等待
id: 261222-use-core-queue-for-hosted-admission
status: active
alignment: aligned
createdAt: 2026-12-22T08:07:34Z
purpose: 让宿主控制业务放行并在重启后延续同一份申请顺序
background: 数值优先级和另一份业务排序会给出不同队首，临时暂停其他申请还会制造虚假状态变化
decision: 由宿主驱动被动内核，按身份移动申请，以独立等待原因约束准入，按已保存的事实恢复
tags:
  - admission
  - hosting
  - just-run
  - scheduling
relations:
  - type: 归并
    target: 261219-drive-scheduler-as-passive-state
    summary: 保留被动状态机与宿主回收边界，改用显式队列
  - type: 归并
    target: 261219-prioritize-queued-resource-requests
    summary: 保留混合准入与余量保护，移除数值优先级
---

## 目的

管理员可以让某次申请先尝试，也可以让指定工作等一批任务结束。两种操作能够分别使用，服务重启后不需要客户端再排一次队。

## 背景

把 B 移到 A 前面不能保证 A 等 B 结束：B 暂缺资源时 A 仍可能获配。反过来，用临时暂停改变选择，会把一次改序记录成许多次控制操作。若宿主还用业务项名维护列表，遇到同键复用、尚未取票的后继、运行中的新申请时，两份次序就可能指向不同对象。

## 决策

- 采用: JR 串行驱动[被动内核](../../../vendor/scheduler-core/docs/decisions/261222-order-admission-by-topology.md)。业务身份、授权、实际派发、外部确认和保存归宿主；合法次序、票据和占用归内核。查询把当前队列映射回业务位置，移动按原身份和修订提交。没有第二份排序，不把旧数值折算成位置。
- 排队时的占位不是获配。运行中显式排队和初次派发共同竞争，获配即记账；立即增加只取余量，等待通知不保留份额。归还、撤销、停止是不同事实；[降额](261219-apply-capacity-at-admission.md)不收回已有占用。外部释放未确认不得在本地提前回收。
- [同批前置](261220-order-hosted-calls-by-explicit-relations.md)和插队等待都约束能否派发。后者还限制新增占用，由插队批次持有；整批确认结算后只解除它自己的等待，不回滚后来的移动或手动控制。需要同时生效的激活、移动和等待先共同保存，再允许外发。
- 相同初态与输入，包括外部选择，决定相同的获配次序和占用变化。恢复沿用已保存的票据和请求身份，不能重新选择、再次记账或猜测外部结果。[触发](261218-separate-subscriptions-from-admission.md)与[回收](261218-manage-instance-lifetimes-by-environment.md)仍由宿主驱动。
