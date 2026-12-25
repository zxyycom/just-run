---
title: 插件按字段声明是否共用环境默认值
id: 261224-share-settings-by-field
status: active
alignment: aligned
createdAt: 2026-12-24T08:09:23Z
purpose: 让多个插件复用同一环境的默认值，同时保留各自的例外
background: 多个媒体插件可以使用同一个 Python 解释器，但同名字段未必含义相同
decision: 字段默认自用。仅对显式声明共用的字段，Settings 才合并环境默认值，插件专属值优先
tags:
  - plugins
  - settings
relations: []
---

## 目的

让用户在同一环境中只设一次通用偏好，也能单独为一个插件改值。插件只声明需要哪些字段、哪些可以共用。

## 背景

例如，[Image Kit](../../../plugins/extensions/image-kit/README.md) 和 [Video Kit](../../../plugins/extensions/video-kit/README.md) 可以共用 Python 解释器，某个插件也可能需要独立的 Python 环境。反过来，两个插件即使都有 `quality` 字段，也可能采用不同的量表。字段同名不足以判断能否共用。

## 决策

- 采用: 设置字段默认仅供本插件使用。只有插件在字段上显式声明允许环境共用，[JR Settings](261224-unify-plugin-settings.md) 才为该字段读取并合并环境中的共用值。未声明共用的同名字段仍按插件隔离。
- 插件专属值优先于共用值。修改或撤销专属值只影响该插件，共用值保持不变。
- 环境共用描述的是值的适用范围，与是否从环境变量取值分开。Settings 按允许的来源和字段约束解析，向插件交付生效配置。声明共用不扩大来源权限。
