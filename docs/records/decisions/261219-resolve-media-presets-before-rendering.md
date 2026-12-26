---
title: 拼版与绘图按生效参数执行
id: 261219-resolve-media-presets-before-rendering
status: active
alignment: aligned
createdAt: 2026-12-19T06:53:10Z
purpose: 让同一份输入和参数可重现版式，换预设时仍满足输出限制
background: 渲染时按名称分支会隐藏行为，普通字段覆盖也可能放宽拼版上限
decision: 按默认值、预设顺序和显式选项确定偏好，拼版输出的硬限制取交集
tags:
  - just-run
  - media
  - presets
relations: []
---

## 目的

让调用者能解释成品为什么这样排、怎样改动一个选项，以及如何用回执中的参数重现版式。

## 背景

比较候选时，调用者可能只想把小图编号从省略改成外置。如果渲染器仍按预设名决定是否显示编号，单看参数就无法预测结果。配色可由最后一次选择决定，两个同时适用的输出上限却要一起满足。

## 决策

- 采用: Image Kit 拼版与 Plot Kit 绘图把预设作为参数简写。偏好从入口默认值开始，按列表顺序展开预设，最后应用显式选项。预设名只记录来源，绘制按生效参数执行。
- [拼版输出硬限制](../../../plugins/extensions/image-kit/README.md#输出预算和复现)取交集；建议尺寸和软预算仍按偏好处理。JR 的[通用合并](../../../plugins/dsl/docs/requests.md#引用与合并)会覆盖同名标量。需要同时生效的限制应交给插件合并，不能先用 `$merge` 消去其中一个。
- 用同一批原件和[拼版回执](../../../plugins/extensions/image-kit/README.md#按回执回到原件)，或同一份数据和[绘图回执](../../../plugins/extensions/plot-kit/README.md#从实验表开始)，核对布局、标签、坐标和规格。字体和编码器会影响文件字节，字节相同不作为版式复现的条件。
