---
title: 把能力匹配与项目搜索分开
id: 261227-match-capabilities-apart-from-discovery
status: active
alignment: aligned
createdAt: 2026-12-27T07:47:27Z
purpose: 让已有声明的调用方可以直接判断候选，日常搜索仍一次返回符合要求的入口
background: 只在 Manager 内匹配，已经选好候选的项目也要构造环境和别名才能复用规则
decision: Capabilities 只判断给定声明与条件，Manager 选择环境、合并配置、筛选并返回可点查的候选
tags:
  - actions
  - discovery
  - plugins
relations: []
---

## 目的

项目已有画室给出的多组限制，希望直接判断其中有没有一组能接 12 张图并输出 4K。另一个项目只知道需求，想从已接入的工具中找画室。两者应得到相同的判断依据。

## 背景

把[按声明匹配](261226-search-declarations-without-schemas.md)做成项目搜索的一步，能为日常使用省去选源和查入口的工作。
但如果只公开搜索，前一个项目即使已经取得声明，也得为每个候选准备 JR 清单和公开入口。把规则复制到调用方又可能导致同一份声明得出两个答案。

## 决策

- 采用: 由主线插件 [Capabilities](../../../plugins/capabilities/README.md) 接收一个候选的生效声明与条件，返回判断及逐组依据。公开普通函数和只读动作，允许调用方自行提供数据，单独使用时无需项目搜索环境。
- [Manager](../../../plugins/manager/docs/search.md) 负责选环境、找入口、按别名合并配置。它直接复用匹配函数，按查询要求筛选结果，保留来源和点查参数。是否展示未命中的候选由调用方决定。
- 用[另一个项目](261218-design-for-the-next-consumer.md)验证边界：只带匹配插件就能判断给定声明；把同样的数据交给搜索时，即使默认列表隐藏了未命中项，查全部仍能看到相同依据。
