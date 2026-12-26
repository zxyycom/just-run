---
title: 显式选择项目与全局命令环境
id: 261217-select-command-environments-explicitly
status: active
alignment: aligned
createdAt: 2026-12-17T12:47:12Z
purpose: 让同一项目在不同机器上选择一致的命令和动作
background: 缺少命令时暗中回退会掩盖依赖缺失，全局工具也需要处理本地项目
decision: 最近项目接管命令选择，用同一制品的另一入口显式选择全局，按命令约定解析操作对象
tags:
  - cli
  - environments
  - just-run
relations: []
---

## 目的

让使用者能预测某条命令由谁提供、操作哪个项目，并能在项目内显式使用全局工具。

## 背景

项目遗漏一个命令时，如果自动使用某台机器上恰好存在的同名命令，别的机器就可能失败或得到不同结果。全局工具又常需要操作本地清单。

## 决策

- 采用: [普通入口](../../composition/invocation.md#从目录找到入口)选择工作目录向上最近的项目，仅在没有项目时使用全局环境。已选项目缺命令或清单错误时直接报错。显式全局入口跳过项目选择。两者由同一项目声明，共用一份制品，只改变启动参数。
- 把命令来源与操作对象分开。例如在 A 项目中运行 `global-jr run ../B/count.yaml`，全局提供命令，A 提供动作，B 提供请求文件。管理命令则按选中环境操作，可[显式指定项目](../../composition/tools.md#接入工具)。
