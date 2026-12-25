---
title: 按产物组合媒体插件，拼版入口共用一份预设
id: 261219-share-media-presets-across-entry-points
status: active
alignment: aligned
createdAt: 2026-12-19T07:26:11Z
purpose: 让评选、普通拼版和独立交付按同一份参数工作，保留取数与重绘的独立性
background: 仅在一个项目命令注入渠道参数，换到评选回调就无法重现相同预算
decision: 五个插件独立交付，Image Kit 集中提供拼版预设，使用方判断适用渠道并组合动作
tags:
  - just-run
  - media
  - plugins
  - presets
relations:
  - type: 修订
    target: 261219-compose-media-tools-as-optional-projects
    summary: 保留独立插件，将拼版渠道参数从单个使用方移入共享配置
---

## 目的

同一组图片从普通拼版换到评选时，能沿用原来的预算。换用其他项目、只读测量结果或用已有数据重绘时，按需选择工具。

## 背景

渠道参数原先由使用项目的一个命令注入。评选回调和独立构建都能调用拼版，却拿不到同名的预算配置。逐个入口复制会让同一预设产生不同的限制。渠道实测又有适用范围，不能据此为所有请求自动选定预算。

## 决策

- 采用: 各入口将预设名与显式参数交给 Image Kit。[拼版配置](../../../plugins/extensions/image-kit/presets.json)集中维护通用和渠道预设，随插件一起交付。使用方按任务和实测条件选择组合、补充约束，渲染器只看[生效参数](261219-resolve-media-presets-before-rendering.md)。
- 保持[五个项目独立选装](../../../plugins/README.md#可选项目)。Image Kit 处理图片，Video Kit 定位画面时点，Audio Kit 测声，Plot Kit 用数据绘图，Pick Board 保存评选反馈。使用方组合动作、选择运行环境并负责素材登记。JR 核心只负责通用执行。
- 小结果直接传 JSON；大表和媒体传文件引用，保留坐标、时点、单位和影响判断的提醒。供绘图选择的数据列外置时保留同一选择路径，让调用者可以独立重绘。
- 插件按动作使用 Python、FFmpeg 等已有工具。另一个项目备齐相应依赖后，应能脱离作者目录调用安装包。历史请求与存档仍由原工具解释。
