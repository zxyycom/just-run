---
title: 常规构建准备可发布的 Node 项目，制包和安装交给 pnpm
id: 261228-prepare-publishable-node-projects
status: active
alignment: unaligned
createdAt: 2026-12-28T11:22:29Z
purpose: 让 JR 和插件像普通 Node 项目一样交付，安装后仍能按原清单组合
background: 先制包再解开改写，使交付内容在 pnpm 选完文件后才定稿；强制合并模块还可能改变加载行为
decision: JR 准备可直接制包的项目目录，pnpm 负责常规制包、发布与安装；自足命令和纯 Node 离线安装按需另做
tags:
  - build
  - node
  - pnpm
  - project-delivery
relations: []
---

## 目的

让作者把构建结果直接交给 pnpm。其他项目安装后就能使用提供方声明的 Node 模块或 JR 入口，无需修补文件。

## 背景

先制包再解开改写，作者就无法在制包前检查最终项目。构建器还要保证重新归档时选出的文件与 pnpm 一致。

两个模块可以同名导出 `run`，却需要不同依赖。静态合并可能让只读本地数据的命令也加载另一个动作的依赖。
[源码联调](261218-use-source-without-publishing.md)能执行 TypeScript，也不能证明安装后的包可以直接加载它。

制包方式并不决定使用方能找到哪些工具。[同名同版对照](../investigations/261228-switch-jr-environments.md)中，三个环境中的同一动作分别来自发行源、源码和 pnpm 包。
保留使用方的绑定才能让[本地搜索](261227-search-local-plugins-and-entries.md)和实际调用找到同一个提供方，也保留了在启用前[查发行源](../../../plugins/manager/docs/query.md#查询发行源)的能力。

## 决策

- 采用: [JR 自身](261217-compose-just-run-as-a-project.md)和插件的常规构建都以可直接运行 `pnpm pack` 的项目目录为目标。
- JR 准备 Node 可加载的实现、包入口和配套资源。提供 JR 入口时，保留[可组合的清单](261218-preserve-composition-in-plugin-packages.md)，让引用指向交付文件，保留各模块的导出和加载时机。
- pnpm 按声明选文件、制包，并在使用方[安装和锁定依赖](261218-delegate-node-dependencies-to-pnpm.md)。JR 可代为调用，交付 pnpm 原包。发布是单独授权的操作。
- 自足命令按入口准备 mini 包；接收方只有 Node 且不能恢复依赖时，另做[离线安装包](261224-install-from-sources-or-one-archive.md)。
- [命令环境](261217-select-command-environments-explicitly.md)仍由 JR 选择。宿主包沿用[两个入口](../../../jr.yaml)，开发和试用按次选择 Home 和版本。发行源与包管理器分别选版，保留各自的绑定和锁。
- 在作者目录外安装原包，移开源码，按项目承诺验证 Node 导入、JR 命令挂载、动作调用和资源读取。核对隔离时同时确认使用方和实际来源。
