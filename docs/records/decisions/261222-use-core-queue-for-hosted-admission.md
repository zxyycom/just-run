---
title: 托管准入只使用内核的拓扑队列，显式区分改序与等待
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

- 采用: JR 串行驱动[被动内核](../../../vendor/scheduler-core/docs/decisions/261222-order-admission-by-topology.md)。业务身份、授权、实际派发、外部确认和保存归宿主；合法次序、票据和占用归内核。JR 以内核的拓扑队列为唯一顺序来源，查队时映射业务位置，移动时提交原身份和修订。
- 初次派发和运行中的调额申请共同排队，获配才记账。恢复时，JR 标明暂不能接收结果的原申请，内核按队序判断本轮可供补位的余量。接收方就绪时，JR 再驱动派发。
- 立即增加只取余量，`ctx.wait()` 只提示重试。JR 在返回失败前登记等待，命中后先解绑再通知。仅因竞争被拒时，还要监听内核给出的[竞争依据](../../../vendor/scheduler-core/docs/decisions/261223-explain-usage-retries.md)：竞争者退出可能让出机会，即使实际占用没变。
- JR 知道共享池调整前的上限。单纯扩容仍通知直接等待该池的人，却不会让原有竞争者失去资格。例如等待 GPU 时，竞争者还要 CPU；增加 CPU 不会让出 GPU，减少 CPU 却可能让出，因此降额仍须匹配竞争依据。
- 归还额度、撤销申请与停止执行各自确认。[降额](261219-apply-capacity-at-admission.md)保留已有占用；外部资源须确认释放后才在本地回收。
- [同批前置与插队等待](261223-control-executions-by-position.md)决定能否派发，插队等待还限制新增占用。按来源解除等待时保留当前队序。需要同时生效的激活、移动和等待先共同保存，再允许外发。
- 相同初态与输入，包括外部选择，决定相同的获配次序和占用变化。恢复沿用已保存的票据和请求身份，不能重新选择、再次记账或猜测外部结果。[触发](261218-separate-subscriptions-from-admission.md)与[回收](261218-manage-instance-lifetimes-by-environment.md)仍由宿主驱动。
