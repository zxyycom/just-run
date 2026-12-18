---
title: 让 pnpm 代管的依赖沿用 pnpm 语义
id: 261218-delegate-node-dependencies-to-pnpm
status: active
alignment: unaligned
createdAt: 2026-12-18T03:38:36Z
purpose: 使用者能从 JR 完成依赖操作，不用维护第二套版本选择和启用状态
background: 在 pnpm 的锁之外再记录启用版本，可能让 JS 导入和 JR 调用选中不同版本
decision: 由 pnpm 解析和锁定依赖，JR 协调环境、公开入口与显式命令部署
tags:
  - dependency-management
  - just-run
  - pnpm
relations: []
---

## 目的

让使用者从 JR 完成依赖操作，得到与在目标项目中直接使用 pnpm 一致的结果。

## 背景

[JR 发行源](261216-version-command-and-action-exports-together.md)允许先取得另一版制品，再决定何时启用。pnpm 添加依赖时会更新项目声明、锁和模块解析结果。如果另存一份 JR 启用版本，同一个项目从 JS 导入和从 JR 调用时就可能用到不同版本。

## 决策

- 采用: pnpm 代管的包由使用方的 `package.json` 和 `pnpm-lock.yaml` 记录依赖与解析结果。恢复、添加、更新、移除沿用 pnpm 的语义。添加成功即可按声明使用，不再另写一份 JR 版本锁或要求 `use`。预取按包管理器已有的锁和缓存机制处理。
- 把全局 JR 环境当作一个本地消费项目。项目管理插件确定操作目录、工作区范围和声明来源，接入公开入口，报告实际版本及调用方式。使用者直接从 JR 操作，显式部署的短命令才进入 JR 的命令目录。
- 原有 JR 发行源继续按发行清单和 `jr.lock` 选版。带目标的安装在两种来源下可能产生不同写入；来源不明时先停止，避免旧脚本从只下载变成切换版本。
