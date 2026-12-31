---
title: 按下游需求持续分发 JR 公开 Node 模块
id: 261231-distribute-public-node-modules
status: active
alignment: unaligned
createdAt: 2026-12-31T11:26:16Z
purpose: 让下游按项目锁恢复已选模块、类型和资源，不必构建 JR 或保存制品副本
background: 公开导出和通用制包解决了如何调用和构建，不能让另一个项目在换机时直接取得同一份包
decision: JR 云端构建并持续分发选定的公开 Node 包，首批为 Settings、Object Store 的 access 和 Metrics，消费方按来源、版本和摘要锁定
tags:
  - just-run
  - node
  - project-delivery
relations: []
---

## 目的

让需要进程内调用的 Node 应用自行选版。换一台构建机或退回旧版时，只凭项目记录就能取回同一份实现、类型声明和运行资源。

## 背景

[图片处理用例](https://github.com/zxyycom/just-run/issues/30)既要调用全局命令，又要在应用里识别图片、解析设置和读写统计。
有了[公开入口](261225-colocate-jr-and-node-entries.md)和[制包能力](261225-build-ordinary-node-libraries.md)，下游仍得逐版构建，或维护副本并核对声明和对象索引 SQL。

[云端发行决策](261225-publish-jr-from-a-cloud-workflow.md)规定正式版如何交付验收原件，不决定哪些模块值得持续供应。
由提供方在改动入口时一起核对类型、资源和依赖，能避免各项目重复构建和混版。

## 决策

- 采用: 对有明确下游复用需求、能独立验收的公开 Node 模块，由 JR 持续构建和分发可选的独立包。首批覆盖 Settings、Object Store 的 `access` 和 Metrics。
  [收录插件](261224-keep-real-tools-as-optional-plugins.md)或声明导出不自动带来分发承诺，独立供包也不改变默认安装。
- Object Store 首版只分发[全参数入口](../../../plugins/extensions/object-store/docs/integration.md#在受信-node-进程内出链)，用独立包名 `@just-run/object-store-access`。
  它本就能脱离 Settings 使用。沿用完整插件的包名和版本分发裁剪件，会让同一身份代表两套契约；要求安装完整插件，又让只用这个入口的人处理不需要的 Settings 依赖。
- 由云端构建，优先随 Release JR 同一候选验收并交付原件，不向 npm 发布。沿用同一提交、附件和摘要的核对流程，避免另设一套发布权限和版本来源。
  若发行节奏不能满足独立取件的需要，再评估其他渠道，仍须能按来源和摘要找回原件。
- 共用渠道不等于同版。按[版本联动规则](261225-resolve-linked-versions-for-release.md)，Settings 与 JR 同版，Object Store 和 Metrics 各自定版，`access` 包沿用 Object Store 版本。
  已分发的包内容变化时另定新版本，不用同版新件替换旧件。
- JR 提供可核对的来源、包名、精确版本和内容摘要，在源码外验证声明和运行资源。消费方用[自己的依赖声明和锁](261218-delegate-node-dependencies-to-pnpm.md)固定选择，核验后才切换。
  恢复不依赖全局 JR 的内部目录，也不要求向消费仓库提交 JR 制品。
