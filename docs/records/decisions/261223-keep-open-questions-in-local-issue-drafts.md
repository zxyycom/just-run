---
title: 用本地 Issue 草稿承接未定讨论
id: 261223-keep-open-questions-in-local-issue-drafts
status: active
alignment: aligned
createdAt: 2026-12-23T06:35:29Z
purpose: 让后来者从关键分歧继续讨论，不把提议误认成实施承诺
background: 调查报告保留当时的证据，Change 随结项退出，两者都不适合持续追踪未定方向
decision: 用仓库内的草稿记录关键转折和待决问题，结论收束后按用途交给决策与实施计划
tags:
  - development
  - issue-drafts
  - just-run
relations: []
---

## 目的

跨会话继续讨论时，能找回原始场景、改变判断的反例和下一处需要决定的问题，不必重读对话，也不会因某个方案写得详细就把它当作定案。

## 背景

例如[托管任务控制](../issue-drafts/261223-hosted-task-control.md)从补充回执和调整插队规则，谈到了提交与控制的区别，又转向如何计算共同约束。一次实验可以回答某种计算在给定输入上是否更快，却不能决定用户应该控制什么。用同一份报告反复改写两者，会混淆形成时的证据和当前倾向。把分歧只留在 Change 中，结项后又无法回看。

## 决策

- 采用: 需要继续讨论的问题用[本地 Issue 草稿](../../development/knowledge-maintenance.md#本地-issue-草稿)保存关键转折和当前分歧。它不产生远端 Issue，也不代表实施授权。
- 调查报告保存可复核的认识。形成长期取舍时仍[及时记录决定](261222-maintain-decisions-when-choices-are-made.md)，不必等整个话题结束。讨论收束后，只有需要实施的结论才交给 Change；保留草稿解释讨论经过。
