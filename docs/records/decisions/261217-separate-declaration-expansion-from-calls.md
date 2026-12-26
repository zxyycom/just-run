---
title: 区分声明复用、入口绑定和动作调用
id: 261217-separate-declaration-expansion-from-calls
status: active
alignment: aligned
createdAt: 2026-12-17T12:47:17Z
purpose: 让作者能判断一个引用取回数据、选择入口还是触发调用
background: 相似的简写会掩盖解释时机，递归解释所有对象也会改写用户数据
decision: 按使用位置和目标解释引用，分开声明展开、命令绑定与运行时求值
tags:
  - dsl
  - just-run
relations: []
---

## 目的

让读者能根据所在位置判断一段 YAML 是在复用声明、指定目标，还是请求执行动作。

## 背景

命令树引用和动作名都可能用 `$` 开头。若仅凭前缀递归解释全部数据，示例中的文本或 Schema 自己的引用也会被提前改写。若每种插件各写一份引用规则，同一片段又可能得到不同解释。

## 决策

- 采用: 先确定引用的来源、目标和使用位置，再决定简写。由 DSL 展开[声明中的数据引用与合并](../../composition/manifest.md#复用声明)，由 CLI 解释签名和命令树。展开 `$/defs/titles` 取回子命令声明，`call: $count` 指定调用目标，读清单时两者都不执行动作。
- 请求按[请求语法](../../../plugins/dsl/docs/requests.md#引用与合并)解释，普通字符串保留原值；嵌套动作只在声明的槽位或回调位置按需取用。复用一段声明不等于复用执行结果。
