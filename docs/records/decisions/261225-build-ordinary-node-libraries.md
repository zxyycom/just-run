---
title: 把普通 Node 库作为 JR 的通用构建目标
id: 261225-build-ordinary-node-libraries
status: active
alignment: aligned
createdAt: 2026-12-25T13:24:57Z
purpose: 让只提供 Node 模块的项目也能使用 JR 的公开构建能力
background: 插件可以同时导出 Node 模块，但单独交付库仍依赖项目各自的构建脚本
decision: JR 支持构建普通 Node 库，库作者无需为此额外提供 JR 动作或 CLI 命令
tags:
  - build
  - node
  - project-delivery
relations: []
---

## 目的

只导出 Node 模块的库和同时提供 JR 动作的插件，都能用同一套公开构建能力交付给 Node 应用。

## 背景

[同一项目维护 JR 与 Node 入口](261225-colocate-jr-and-node-entries.md)解决的是源码归属问题。
即使项目只提供 Node 模块，作者也需要把公开入口及配套文件交给其他应用。
若只有仓库专用脚本可以完成这一步，其他库作者仍要各自实现相同的交付流程。

## 决策

- 采用: JR 把普通 Node 库作为通用构建目标。仅提供 Node 模块就可以构建库，无需额外声明 JR 动作或 CLI 命令。
- 构建工具负责组织制品。Node 依赖的解析与锁定沿用 [pnpm 的职责](261218-delegate-node-dependencies-to-pnpm.md)。
- 用一个只提供模块的项目验证：通过公开构建入口交付后，独立消费项目能在作者源码目录之外导入并使用该库。
