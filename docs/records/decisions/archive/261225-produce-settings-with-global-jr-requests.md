---
title: 在全局 JR 项目中运行请求以生成设置对象
id: 261225-produce-settings-with-global-jr-requests
status: archived
alignment: aligned
createdAt: 2026-12-25T01:37:14Z
purpose: 让用户用已有的 JR 动作生成默认参数，业务插件只需声明和使用设置
background: 同一动作名在不同项目中可以指向不同实现，另设执行环境或表达式语法会让设置与已有依赖脱节
decision: 用受信全局项目解析生成设置的 JR 请求，按取值用途限制请求参数，由 Settings 接收一个设置对象
tags:
  - composition
  - settings
relations: []
---

## 目的

用户能把已经装好的动作组合成一份设置来源。业务插件仍按自己的声明取得参数，例如图片工具只需要一个整数质量值。

## 背景

同一份请求调用 `$policy.image`，用户的全局项目和当前目录的项目可能各有一个 `policy`。如果取值随工作目录换实现，用户就无法预测谁在生成自己的默认参数。为 Settings 单独安装一套插件又要重复维护依赖和版本。

JR 的[单次组合](../../../../plugins/actions/docs/binding.md#项目入口)已经可以返回根动作的结果。让一份 JR 请求产出对象，用户就能沿用原有的绑定和组合写法，Settings 也无需在普通数据中寻找并解释动作。

## 决策

- 采用: 生成动态设置的文件是 [JR 请求](../../../../plugins/dsl/docs/requests.md#单次调用)。在受信的[全局项目](../../../composition/tools.md#接入工具)中解析其动作，复用该项目的依赖和锁。设置的消费方和请求文件所在目录都不改变绑定来源。
- JR 按原有语法解析和执行请求。取值入口在执行前额外限制与返回单个设置对象不相容的参数。Settings 接收根动作返回的一个对象，按[插件声明](../261224-derive-settings-files-from-one-schema.md)核对允许的字段和来源，沿用[共用与专属设置的合并规则](../261224-share-settings-by-field.md)。
- 全局项目提供实现，执行授权仍由[受信入口](../261224-unify-plugin-settings.md)决定。普通项目文件不能借此调用用户的全局动作。查看声明和生成模板不执行取值请求，凭据仍由受信执行端按需取得。
