---
title: 按调用链深度限制动作嵌套
id: 261225-bound-action-nesting
status: active
alignment: aligned
createdAt: 2026-12-25T03:05:58Z
purpose: 允许有终止条件的递归，避免动作在同一执行环境中无限嵌套
background: 动作或设置来源重复出现并不能说明调用无法终止，按名称禁用递归会误拒绝正常组合
decision: 运行时按当前异步调用链限制动作深度，同一环境的入口延续计数，普通函数可自行使用独立保护器
tags:
  - runtime
  - settings
relations: []
---

## 目的

插件作者可以用递归处理树形数据，也能用已有的 JR 动作组合默认参数。即使某一条分支缺少终止条件，也要在进入下一层动作前有明确的停止点。

## 背景

同一动作再次出现时可能已经处理到下一棵子树；反过来，一直调用不同动作也可能嵌套过深。[设置请求](261226-resolve-settings-actions-at-default-entry.md)还可以从另一个 Runtime 继续调用。如果按动作名或请求文件路径拒绝重入，会误拒绝正常工作；如果只在单个 Runtime 计数，切换入口就会丢失原有深度。

## 决策

- 采用: JR 在[进入动作](../../../plugins/actions/docs/binding.md#动作嵌套深度)时统一限制当前分支的深度。求键与实际执行算同一层，同级分支分别继承父层。切换同一 JavaScript 环境中的 Runtime 或制品副本时延续计数，不把深度写入业务参数。
- 只为这项检查传递层数，不保存每层的动作名和实参。普通函数若有自己的限制，显式使用[独立保护器](../../../plugins/runtime/README.md#限制嵌套深度)，不占用动作层数。
- 深度限制针对执行中的嵌套。[声明展开](261217-separate-declaration-expansion-from-calls.md)必须能完成，[共享调用](261215-share-calls-by-explicit-key.md)不能等待自身。这两类错误仍由掌握依赖关系的组件判断。
