---
title: 在 JR 仓库收录能示范实际用法的可选插件
id: 261224-keep-real-tools-as-optional-plugins
status: active
alignment: aligned
createdAt: 2026-12-24T02:55:29Z
purpose: 让使用者能直接选用工具，也能从真实项目学会怎样组合 JR
background: 只收通用基础能力会失去完整用例，把工具都放进核心又会增加无关依赖
decision: 按实际用途、复用和示例价值收录可选插件，收录与纳入核心或默认安装分开判断
tags:
  - examples
  - just-run
  - plugins
relations: []
---

## 目的

让使用者能选装一件好用的工具，也能看着它的公开入口和实现，为[另一个项目](261218-design-for-the-next-consumer.md)写出类似的组合。

## 背景

短例子能演示如何传回调，却很难说明一个完整工具怎样预选常用步骤、允许替换其中一步，又能单独交付。例如[评选工具](../../../plugins/extensions/pick-board/README.md)本身可以拿来用，[换一组候选再拼版](../../../examples/media/again.yaml)又示范了怎样组合两个独立项目。

如果要求每件工具都适用于所有 JR 用户，这类例子反而很难留下。只有用到某件工具的人才需要准备它的运行环境。

## 决策

- 采用: JR 仓库收录能扩展实际使用场景、值得其他作者仿写的[可选插件](../../../plugins/README.md#可选项目)。功能完整、面向特定领域或代码量大，本身都不是排除理由。收进源码仓库不意味着加入核心或随默认发行版安装。
- 评审时看其他项目能否按公开说明选装和使用，哪些步骤可以单独复用，以及不选装时是否影响无关用法。专属账户、私有数据和具体部署选择留给使用方。具体改动仍按[原始用例](261222-review-contributions-by-use-case.md)验收。
