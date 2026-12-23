---
title: 日常测试按调用方风险取舍，专项审查再用 Test Design
id: 261223-keep-everyday-testing-lightweight
status: active
alignment: aligned
createdAt: 2026-12-23T08:41:40Z
purpose: 让开发者便于试验，同时保留能发现实际错误的回归测试
background: 实现和断言可能沿用同一个误解，强制逐条举证或把断言移入工作流都增加日常成本
decision: 日常按简短原则直接验证和写测，方案比较、验证难题和成组审查再用 Test Design
tags:
  - development
  - testing
relations: []
---

## 目的

让开发者随时能换输入、看结果，把长期维护的精力留给调用方真正承担的风险。

## 背景

[从测试账本到工作流的回顾](../investigations/261223-separate-development-feedback-from-regression-tests.md)说明，同一个误解可能同时写进实现和断言。把断言移进工作流仍会锁定这种误解；要求每次试验都逐条举证，又增加了尝试其他输入的成本。

[原单接续试点](../issue-drafts/261223-development-feedback.md)中，换中断点和重启后重放都用到了同一套准备代码。值得长期拦截的是查错进度和重复发单，试过的每个页码却不必各留一个用例。

## 决策

- 采用: JR 在[开发约定](../../../AGENTS.md#测试与验证)里给出日常判断原则。开发者可以直接写普通测试、复用准备函数，按调用方依赖的行为和错误风险决定保留哪些检查。
- 比较测试方案、解决验证难题或系统审查一组存量测试时，再使用 [Test Design](../../../.agents/skills/test-design/SKILL.md)。这些任务需要权衡多种做法或识别删减后失去的保护，值得投入专项分析。
