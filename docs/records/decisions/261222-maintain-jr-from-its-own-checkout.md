---
title: 以 JR 仓库为独立工作区
id: 261222-maintain-jr-from-its-own-checkout
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:23Z
purpose: 让换了机器或接手项目的维护者能定位改动并复验结果
background: 个人环境与上层仓库会悄悄补足缺失的工具、规则和依赖
decision: 以递归检出和明示前置为起点，随仓维护开发入口，分别验证源码和交付物
tags:
  - development
  - just-run
relations: []
---

## 目的

让另一位维护者拿到同一修订和一条需求，就能找到契约、准备环境、修改并复验。

## 背景

在长期使用的私有工作区，父仓的依赖、个人安装的命令和历史对话很容易补上 JR 本身缺失的信息。换到独立容器后，原来能运行的命令可能找不到工具，也可能悄悄用了另一版。

## 决策

- 采用: 以[独立检出的 JR 源码](../../development/guide.md#从本仓运行)为维护起点。仓库记录调度内核修订，提供开发导航、工具准备说明和检查入口。
- 维护者按源码修订复验改动；使用者仅凭[实际交付的版本](261217-deliver-offline-usage-docs.md)核对用法。分别验证这两条路径，才能发现被源码目录或个人环境掩盖的缺件。
