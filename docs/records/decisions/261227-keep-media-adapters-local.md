---
title: 媒体工具共用一份实现，各自携带单次调用入口
id: 261227-keep-media-adapters-local
status: active
alignment: aligned
createdAt: 2026-12-27T09:11:54Z
purpose: 每个媒体工具在源码、插件包和独立命令中都能单独调用 Python
background: 逐份修改易遗漏，只在打包时复制却会让直接运行源码的用户缺少入口
decision: 由 Native Process 维护单次调用实现，作者显式同步到四个工具，检查只报告差异
tags:
  - plugins
  - project-delivery
relations: []
---

## 目的

使用者只拿一个[媒体工具](261219-share-media-presets-across-entry-points.md)并备好它声明的依赖，就能从源码、插件包或独立命令调用 Python。维护者修正一次输入处理，四个工具得到相同的行为。

## 背景

Audio、Image、Plot、Video 的脚本和业务参数不同，启动一次 Python、解码命令输入和收取结果的步骤相同。手工维护四份实现容易漏掉其中一份。
只在构建时生成本地文件会使源码不能直接运行。改为导入作者目录之外的私有实现，又会要求每个使用方准备额外项目。

## 决策

- 采用: [Native Process](../../../plugins/native-process/docs/python.md#维护单次入口) 维护单次调用实现。作者显式同步到四个工具，随各自源码保留本地副本，脚本选择和业务参数由各工具处理。
- 验证和测量只报告差异，让维护者能先核对本地改动。安装、打包和运行都使用已交付的内容。
- 需要不同调用协议时，先判断差别是否属于工具本身。若改变供应方式，分别用独立源码、安装包和移位后的命令核对可用性。
