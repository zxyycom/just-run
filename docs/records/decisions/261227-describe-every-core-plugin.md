---
title: 每个核心插件都用清单和说明交代用途
id: 261227-describe-every-core-plugin
status: active
alignment: unaligned
createdAt: 2026-12-27T08:36:24Z
purpose: 让使用方不看源码也能判断一个核心插件提供什么、从哪里使用
background: 按命令或实现规模决定是否写说明，会漏掉只提供一个普通函数的核心插件
decision: 核心插件在 jr.yaml 标明名称和用途，由自身 README 说明真实入口与最小用法，按需公开动作和命令
tags:
  - documentation
  - plugins
relations: []
---

## 目的

读者拿到任一 JR 核心插件，都能先判断它解决什么问题，再从插件本身找到可用的入口和预期结果。

## 背景

核心插件有时只提供一个普通函数。按命令或动作列表找工具，会漏掉这类实现；只看包导出名，也难判断应该用哪个函数。
例如，[Paths](../../../plugins/paths/README.md) 能判断路径是否在指定目录下，调用它只需导入模块。
如果为了让人发现这项能力而额外包装成动作，就把说明需求变成了新的调用契约。

## 决策

- 采用: JR 主线维护的每个核心插件都有自己的 `jr.yaml` 和 README。单函数插件也适用，篇幅按需要决定。
  清单用 `name` 和 `description` 标明身份与用途；[插件自己的说明](261226-document-behavior-with-its-owner.md)交代使用前提、实际入口和一个能核对结果的最小用法。
- [公开入口](261226-expose-only-declared-entries.md)按实际用法声明。只提供 Node 模块时，由包清单公布导出，JR 的项目说明仍可读取，动作和命令列表可以为空。
- 这是对 JR 自身源码的维护要求。内部辅助函数随所属插件说明，第三方项目仍可只提供 Node 包。制品按[使用场景](261217-deliver-offline-usage-docs.md)交付资料。
