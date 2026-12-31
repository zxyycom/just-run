---
title: JR 云端验收限于 Linux，实际体验以使用者反馈为据
id: 261231-limit-jr-cloud-checks-to-linux
status: active
alignment: unaligned
createdAt: 2026-12-31T12:18:36Z
purpose: 让维护者分清发行检查能证明的结果和使用者实际遇到的情况
background: 把本机试装和换源步骤搬到云端 Windows，仍然只是在复跑维护者预设的路径
decision: Release JR 预演和正式发行只在 Linux 做基础检查与制品核验，不用测试或角色试用代替真实使用反馈
tags:
  - just-run
  - project-delivery
  - testing
relations: []
---

## 目的

核对 JR 候选制品是否符合交付契约，不把检查通过当作使用者对实际体验的确认。

## 背景

[云端发行](261225-publish-jr-from-a-cloud-workflow.md)要求交付验收过的原件，并不要求在云端重现使用现场。
把本机试装和换源步骤搬到云端 Windows，操作路径仍由维护者预设。即使短命令指向了新来源，也不能说明使用者在自己的环境里如何选择来源、判断切换结果。

## 决策

- 采用: 本仓 [Release JR](../../../.github/workflows/release.yml) 的手动预演和正式发行都只在 Linux 构建、运行基础门禁、核验制品契约。云端不检查 Windows，试装也不例外；不留可选作业，不模拟或转交其他远端。
- 自动化回归和维护者手测只说明受测条件下的基本行为。[角色试用](261230-try-from-the-users-starting-point.md)检验能否独立发现路径。三者都不能代替真实使用反馈。
- 判断实际体验时，在[原讨论](../../development/contributing.md#维护者如何处理和回复)说明用法，请使用者按日常方式操作并反馈。没有反馈就不代为确认，也不把使用者确认设为所有 Change 或发版的前提。
