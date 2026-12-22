---
title: 跨仓协作按使用方的原始需求验收
id: 261222-review-contributions-by-use-case
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:23Z
purpose: 让使用方交出可复现的场景，由 JR 维护者负责公共方案
background: 私有工作区的实现能证明需求，却可能依赖特定版本、部署和业务选择
decision: 使用方提供场景或局部实现，JR 选择通用做法、验证并在原讨论说明用法与余项
tags:
  - contributing
  - development
  - just-run
relations: []
---

## 目的

即使 JR 采用了另一种实现，使用方也能从回复中找到原场景的用法、限制和验证结果。

## 背景

不同工作区可能使用不同平台、插件版本和私有配置。局部实现能说明需求，却不一定适用于其他项目。要求提交者持续跟进公共主线，会让一次业务反馈变成长久的维护负担。

## 决策

- 采用: [跨仓 Issue 或 PR](../../development/contributing.md#提交场景或改动)以可公开复现的场景和预期结果为起点。使用方可以附局部方案，业务流程和私有配置仍由使用方维护。
- JR 维护者选择复用现有能力、采纳改动或另行实现，负责验证公共部分，在[原讨论](../../development/contributing.md#维护者如何处理和回复)说明适用条件、用法或示例、实测范围和剩余问题。
- 按原始需求判断是否[关闭](../../development/contributing.md#验收与关闭)。分支合入不等于需求全部解决；公共能力的验收也无需等待每个使用方部署。
