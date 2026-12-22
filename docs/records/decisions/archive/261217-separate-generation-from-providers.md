---
title: 把通用生成流程与渠道适配分开
id: 261217-separate-generation-from-providers
status: archived
alignment: aligned
createdAt: 2026-12-17T12:47:21Z
purpose: 让图片和视频共用生成入口，渠道按使用项目独立维护
background: 站点和模型经常变化，散落的本机配置难以随工具选版，真实凭据也不能进入发行物
decision: 由 Generate 提供通用命令和动作，项目插件管理渠道实现和配置，凭据由运行环境提供
tags:
  - generate
  - just-run
  - plugins
relations: []
---

## 目的

让图片和视频共用生成流程，同时允许不同使用方选择并维护自己的渠道。

## 背景

把站点、模型与渠道适配写进通用实现，会让一次局部变更影响所有使用者。把它们留作无版本的机器配置，又难以判断一次请求实际使用了哪套实现。

## 决策

- 采用: 由 [Generate](https://github.com/zxyycom/just-run/blob/274ee0c5a9cc84b07c06bf56e73d40d2de97b3f6/plugins/generate/README.md) 提供可公开分发的命令与动作，按渠道约定提交、续查和取件。图片与视频由所选模型和渠道处理，无需按媒体类型拆成两套项目。
- 使用方把站点、模型登记和适配逻辑放在自己管理的项目插件中。需要固定版本时让命令和动作绑定同一渠道实现。保留运行时指定渠道的接入方式。凭据在运行时从包外取得，私有适配与通用实现分别交付。
