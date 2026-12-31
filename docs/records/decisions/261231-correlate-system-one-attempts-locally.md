---
title: System One 用调用方事先保存的尝试号关联回执与统计
id: 261231-correlate-system-one-attempts-locally
status: active
alignment: aligned
createdAt: 2026-12-31T08:31:25Z
purpose: 同题并发或回执丢失时，调用方仍能查回已记录的那次尝试
background: 相同输入可能对应多次发送，回包顺序不可靠，写库时才生成的行号也无法事先保存
decision: 调用方可逐次提供随机号，只关联详细结果和所选统计目标；重号保留各笔，查重和外部受理另行核对
tags:
  - plugins
  - system-one
relations: []
---

## 目的

同一题单并发发送两次，即使回包乱序或其中一份回执丢失，调用方仍能按事前保存的号码查回已记录的那一笔。

## 背景

两次尝试的输入和字节数可以完全相同，用题名区分还会把业务内容带入统计。System One 到写入 SQLite 时才生成行主键，统计回调则不经过这一步。若只在回执中分配号码，丢失回执就失去了查找依据。

## 决策

- 采用: 需要[逐笔核对统计](../../../plugins/extensions/system-one/README.md#按尝试号核对统计)时，调用方在每次调用前生成并保存新的随机尝试号，业务对应关系留在本地。System One 将号码带入详细结果和所选统计目标，发送通道收到的请求保持不变。
- 尝试号 `attemptId` 是查询条件，独立于统计行主键和[调用查重键](261215-share-calls-by-explicit-key.md)。重号时各笔照常保留，无法凭号码唯一归属。旧记录不补造号码，未传号的调用也不要求回调接收新字段。
- 一次尝试至多通知一个统计目标，失败时不换目标。有记录只说明进入过发送阶段，不能证明供应商已受理或计费。停记、取消或统计失败都可能没有记录，不能据此补发；重试前须另行[核对外部受理情况](261215-save-intent-and-reconcile-acceptance.md)。
