---
title: 系统监控轮转回收封块时保留缺口证据
id: 261222-preserve-evidence-on-recording-rotation
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:23Z
purpose: 让接收方能区分已收到的封块和可能漏收的区间
background: 有限空间下无法同时保证持续记录和保留全部历史，目录缺块也不能证明漏收
decision: 默认保留已封块，显式轮转才可强制回收并留下缺口，实际接收以接收方为准
tags:
  - persistence
  - plugins
  - system-monitor
relations: []
---

## 目的

让 System Monitor 在有限空间里持续记录时，接收方仍能核对自己可能缺少哪些封块。

## 背景

保留所有历史和持续写入新块可能发生冲突。接收方保存一块后会删除本机副本，也可能刚保存还没来得及删除。目录里少一块，既可能是已经收走，也可能是写入方先行回收。

## 决策

- 采用: [默认满额停止](../../../plugins/extensions/system-monitor/README.md#选择满额行为)，保留已封块。执行方明确接受丢弃旧块才启用轮转，先利用接收方释放的空间，仍不足时再回收。
- 写入方按会话和块号保留自己强制回收的区间。[接收方](../../../plugins/extensions/system-monitor/README.md#接收轮转封块)用已保存的清单核对实际缺件。缺口记录有界，描述已封块的去向，不能证明未封存的尾段或采样本身完整。
- 缺口记录写入失败就停止回收。[中断后](../../../plugins/extensions/system-monitor/README.md#轮转记录意外退出后)先确认独占权，再为已移走的封块补记缺口，避免清理现场时丢掉依据。
