---
title: 按消费方授权设置选中的默认回调
id: 261225-authorize-default-callbacks-by-consumer
status: active
alignment: aligned
createdAt: 2026-12-25T02:35:08Z
purpose: 让用户替换插件的默认动作，同时保留受信入口对调用权限的控制
background: 直接写死后端限制复用，把设置值直接当全局动作名又会让数据来源决定执行权限
decision: 设置只选择具名绑定，受信入口按插件、配置和字段核对授权，实际调用时才加载和执行全局动作
tags:
  - callbacks
  - settings
relations: []
---

## 目的

用户可以为同一个插件选择不同的默认动作。维护者能独立限定谁可以调用哪个动作，以及何时发生调用。

## 背景

System One 单次命令需要一个发送通道，也可单独刷新账户。读取默认值时还没有要发的材料，刷新也不应取得发送权限。若直接执行设置里返回的动作名，选择默认值的来源就能改写调用权限。

## 决策

- 采用: [普通设置或设置请求](261226-resolve-settings-actions-at-default-entry.md)只返回绑定名。由受信入口确定插件标识、命名配置和字段，按[用户授权表](../../../plugins/settings/docs/providers.md#绑定稍后调用的动作)核对该组合能否使用绑定。选择和授权是两件事。
- 动作绑定与凭据提供方分开。装配时只确定授权和目标；实际调用时再加载全局项目的本地动作并[核对双方契约](261216-validate-callbacks-at-use.md)。调用失败交给业务入口处理，不自动改用另一个目标。
