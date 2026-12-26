---
title: 把版本管理和发行流程做成项目可复用的构建能力
id: 261225-reuse-versioning-and-release-actions
status: active
alignment: aligned
createdAt: 2026-12-25T03:39:34Z
purpose: 让 JR 和其他项目都能用公开动作管理版本并组合自己的发行流程
background: 构建结果可交给下一步，但只在 JR 仓库脚本里串联版本和制品，会让其他项目重复实现同样的步骤
decision: 由构建工具提供通用的版本与发行操作，每个项目选择联动范围、交付物和发布目标，JR 自己也按项目使用
tags:
  - build
  - project-delivery
relations: []
---

## 目的

项目作者能用公开动作校验版本、准备发行物，并把结果交给自己的发布流程。JR 仓库和外部项目使用同一套能力。

## 背景

[构建动作](../../../plugins/build/docs/artifacts.md#在请求中选择构建目标)已经能生成独立入口、插件包或离线安装包。作者还要核对这些制品的版本，决定哪些一起交付。若只在 JR 仓库脚本里组合这些步骤，其他项目仍要重复实现。

项目之间的选择并不相同。例如 [Settings 与 JR 同版](261224-deliver-settings-as-node-package.md)，而只交付独立命令的工具项目可能只需要一个版本和一个文件。两者都需要核对实际制品，却不需要相同的包名、目录或托管平台。

## 决策

- 采用: 把版本管理和发行流程中可复用的操作作为通用构建能力提供。动作返回可供后续步骤使用的结果，项目通过请求选择和组合这些操作。
- 由项目确定哪些组件联动、交付哪些文件以及发布到哪里。JR 自己的发行请求承载 JR 的选择。消费项目仍按[自己的锁](261216-version-command-and-action-exports-together.md)选择依赖版本。
- 用[另一个项目](261218-design-for-the-next-consumer.md)检验边界：作者能沿用版本核对与制品准备步骤，换用自己的交付物和发布目标，无需修改 JR 实现。
