---
title: 让宿主明确提供短命令的全局分派入口
id: 261230-bind-links-to-global-dispatch
status: active
alignment: unaligned
createdAt: 2026-12-30T06:05:15Z
purpose: 从任意项目运行已部署的短命令时，仍由选定的全局环境执行
background: 普通包的两个入口会各自重设调用名，记录创建时的入口可能让短命令误用项目命令
decision: 由宿主提供可执行全局分派的入口，安装方据此创建源码和包链接，发行链接仍直达制品
tags:
  - installation
  - launcher
relations: []
---

## 目的

让用户从任意项目执行全局部署的源码或包命令时，始终由创建链接时选定的全局入口解析工具，工作目录仍可作为工具的输入。

## 背景

[两个 bin 创建的链接](../investigations/261230-reproduce-global-command-links.md)都要求全局分派，但普通包的 `jr` 会重设调用名。项目若恰好提供 `exec`，短命令还会成功执行另一条命令。
只有提供入口的宿主知道同一文件能否按调用名选择环境，或者必须使用另一份启动文件。

## 决策

- 采用: 由宿主明确提供可执行[全局分派](261217-select-command-environments-explicitly.md)的入口。安装方据此生成源码和包的短命令，保留所属 Home、别名及参数。无法确定入口时在创建前指出缺项。
- 固定入口继续使用指定宿主。接到[跟随默认版的入口](261230-switch-global-jr-by-affected-state.md)需要明确选择。发行命令按制品直接启动。
- 验收核对实际提供方，同时覆盖项目缺少和恰好提供同名命令的情况。
