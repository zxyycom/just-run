---
title: 在同一插件项目维护 JR 与 Node 入口
id: 261225-colocate-jr-and-node-entries
status: active
alignment: aligned
createdAt: 2026-12-25T09:29:38Z
purpose: 让调用方按需选用动作或模块，让作者只维护一份实现和项目版本
background: JR 已支持插件包，但部分官方能力的包清单和实现分属两处，跨项目导入还依赖仓库布局
decision: 按能力统一源码项目，按需同目录维护两份清单，跨项目通过公开动作或模块复用
tags:
  - architecture
  - node
  - plugins
relations: []
---

## 目的

同一能力可由 JR 项目组合，也可由 Node 应用直接导入。作者在同一项目中维护实现、依赖和对外入口，
使用方只需要知道所选入口的公开契约。

## 背景

[插件包](../../../plugins/build/docs/package.md)已经支持两种入口。例如 [Magpie](../../../plugins/extensions/magpie/jr.yaml) 既声明动作，
也在同目录的 [Node 清单](../../../plugins/extensions/magpie/package.json)公开模块。

[实现按能力归属](261225-own-jr-implementation-by-capability.md)明确了谁负责行为，但未规定源码项目和包清单如何组织。
例如 Settings 的包清单与插件分处两个目录，开发入口还要跨目录转导。
[目录调查](../investigations/261225-review-project-boundaries.md)也表明，同仓能运行并不能证明另一项目可独立复用。

## 决策

- 采用: JR 仓库按能力组织源码项目。Runtime、Settings、Metrics 各归自己的插件目录，取消根级 `packages/` 这一源码分类。
  源码归属与安装版的文件布局是两个独立问题。
- `jr.yaml` 声明 JR 动作和命令。需要 Node 包的项目在同一目录用 `package.json` 管理包身份、依赖和模块导出。
  同一项目的两种入口共用实现与版本来源。纯 YAML 项目无需额外的 Node 清单。
- 跨项目组合走公开动作，直接导入走提供方公开的模块入口。内部文件可由提供方自行重排。
  用脱离源码目录的消费项目分别验证承诺的入口；[组件之间是否同版](261225-resolve-linked-versions-for-release.md)由发行声明决定。
