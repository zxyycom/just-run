---
title: 用 JR Settings 统一管理各插件的用户设置
id: 261224-unify-plugin-settings
status: active
alignment: aligned
createdAt: 2026-12-24T06:37:29Z
purpose: 让用户按同一种方式管理不同插件的偏好，让作者复用设置的存放和读取规则
background: 各插件自行设计配置文件和取值流程，会重复实现并让同一设置在不同入口产生不同结果
decision: 需要管理用户设置的入口接入 Settings，统一存放、选择来源、合并与解释；普通参数和固定默认值由调用双方约定
tags:
  - just-run
  - plugins
  - settings
relations: []
---

## 目的

用户能用同一套操作保存、查询和撤销不同插件的偏好。插件作者负责声明业务字段，复用设置的存放和读取规则。

## 背景

[对象存储](../../../plugins/extensions/object-store/README.md#选择存储配置)需要选择目标和凭据来源，[图片工具](../../../plugins/extensions/image-kit/README.md)需要质量偏好。
两者都要回答“设置放在哪、这次用了哪个值、删掉覆盖后用什么”。若各入口自行查找和合并，用户从命令行切换到 Node 时可能得到不同结果。

省略图片质量时，采用固定值只需调用双方约定。沿用用户偏好则要知道从哪里读取、多个来源如何取舍。

## 决策

- 采用: 由 JR 官方基础插件 Settings 统一管理用户设置。插件声明稳定标识、字段、类型、默认值和允许的来源。
  Settings 按插件隔离存放，负责读写、选择来源、合并普通值和解释结果。
- [按入口组合](261217-compose-just-run-as-a-project.md)。读取偏好的命令行和 Node 入口共用一份声明和解析逻辑，主动取值后传给业务函数。
  函数默认参数、直接传值和读取一份批次参数都可独立于 Settings。
- Settings 也管理自身允许用户配置的取值方式。扩展提供方由受信方接入，普通设置只引用获准的绑定，不执行文件中的代码。
  用动作计算默认值时遵循[设置请求的信任边界](261226-resolve-settings-actions-at-default-entry.md)。
- [硬限制](261219-resolve-media-presets-before-rendering.md)由业务插件裁定。[凭据](261222-keep-r2-access-at-delivery.md)由受信执行端按需取得；管理命令只查看引用。
