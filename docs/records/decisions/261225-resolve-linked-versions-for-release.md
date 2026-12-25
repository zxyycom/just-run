---
title: 显式选择同版组件和跟随更新的依赖
id: 261225-resolve-linked-versions-for-release
status: active
alignment: aligned
createdAt: 2026-12-25T03:44:55Z
purpose: 让同版组件一起定版，独立插件可以只跟随依赖版本
background: 使用随版库的插件有自己的发行节奏，试构建也不应迫使作者提前改动源码版本
decision: 区分组件同版和依赖跟随，制包时落实精确依赖，正式定版写入源码，试构建允许临时指定版本
tags:
  - build
  - project-delivery
relations: []
---

## 目的

作者能分别决定一个组件用哪个版本发行、它随哪个版本更新依赖，以及本次操作是否修改源码。

## 背景

[Settings](261224-deliver-settings-as-node-package.md) 随 JR 交付。使用它的独立插件可以只更新 Settings 依赖，保留自己的版本序列。若对仓库里所有同值版本号一起做替换，就会把碰巧同版的项目也纳入发行。

## 决策

- 采用: 项目默认独立定版，作者显式指定哪些组件与哪个项目同版，哪些依赖跟随哪个组件。构建或制包时把跟随的依赖落实为精确版本，核对制品声明与实际使用的版本一致。
- 例如，Settings 与 JR 同版。独立插件只跟随 Settings 依赖时，插件自身仍独立定版。依赖变化导致制品变化时，以新的插件版本发行，已发布的旧版和[使用方的锁](261216-version-command-and-action-exports-together.md)保持不变。
- 将写回源码与指定本次构建版本分开。正式发行先提交定版结果，构建按该提交核对版本；[隔离试装](261218-use-source-without-publishing.md)可以临时指定版本，沿用相同的联动规则，保持源码不变。
