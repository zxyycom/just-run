---
title: 使用方以普通动作组合生成流程
id: 261222-compose-generation-in-caller-projects
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:23Z
purpose: 让生成任务直接复用 JR 的请求、调度和接续能力
background: 通用执行已能承接原有调度职责，剩下的站点和模型选择取决于使用项目
decision: 用普通动作接入渠道，由使用项目组合生成流程，有具体共性缺口时再扩展 JR
tags:
  - generate
  - just-run
  - plugins
relations:
  - type: 替代
    target: 261217-separate-generation-from-providers
    summary: 保留渠道归属，以普通项目组合取代统一生成入口
---

## 目的

让生图和生视频直接使用 JR 的通用执行能力，使用方能按自己的模型和渠道组合流程。

## 背景

Generate 曾把提交、续查、取件统一成一套入口。JR 已能用普通动作执行请求、管理额度并接续外部工作。保留这层入口，就要在动作契约之外再维护一套渠道契约，而站点选用、模型参数和取件方式仍由具体业务决定。

## 决策

- 采用: 使用项目选择站点和模型，把渠道适配写成[普通动作](261217-bind-functions-as-actions.md)，按需组合，凭据从包外取得。JR 直接执行这些动作，不再维护 Generate 及其专属渠道接口。
- 需要跨进程接续时，渠道动作负责[保存外部工作的身份](../../../plugins/execution/docs/context.md#子调用和外部工作)，宿主按原调用恢复。需要调度时，直接声明资源和关系。
- 只有具体场景暴露出共同缺口时，再考虑扩展 JR。图片和视频都要发请求，本身不足以要求一个共同的中间层。
