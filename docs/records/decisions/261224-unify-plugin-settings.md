---
title: 由 JR Settings 统一插件配置的读取与管理
id: 261224-unify-plugin-settings
status: active
alignment: aligned
createdAt: 2026-12-24T06:37:29Z
purpose: 让用户按同一种方式管理不同插件的设置，插件作者只需声明业务需要
background: 各插件自行设计配置文件和取值流程，会重复实现并让同一设置在不同入口产生不同结果
decision: 由官方基础插件 Settings 管理配置存放、来源、合并与解释，各插件声明字段、默认值、允许来源和业务约束
tags:
  - just-run
  - plugins
  - settings
relations: []
---

## 目的

让用户学会一次设置、查询和撤销，就能用于不同插件。让下一个插件作者只需描述业务需要的参数，不必再设计配置文件或编写读取流程。

## 背景

[对象存储](../../../plugins/extensions/object-store/README.md#选择存储配置)需要选择目标和凭据来源，[图片工具](../../../plugins/extensions/image-kit/README.md)需要质量偏好。两者的字段不同，但都要回答“设置放在哪、这次用了哪个值、删掉覆盖后用什么”。即使约定了同一种文件格式，若每个入口仍自行查找和合并，用户从命令行切换到 Node 时仍可能得到不同结果。

## 决策

- 采用: 由 JR 官方基础插件 Settings 提供统一的设置入口与取值规则。插件声明稳定标识、字段、类型、默认值和允许的来源。Settings 负责按插件隔离存放、读写、选择来源、合并普通值并解释结果。新增插件不需要修改 Settings，也不需要知道文件路径或格式。
- 同一插件的命令行和 Node 默认入口复用同一份声明与解析逻辑。Settings 也管理自身允许用户配置的取值方式。需要扩展来源时，由受信方接入提供方，业务设置只引用已获准的绑定，不执行设置文件中的代码。
- 统一取值不赋予额外权限。图片质量可以覆盖，[硬限制](261219-resolve-media-presets-before-rendering.md)仍由业务插件裁定；[凭据](261222-keep-r2-access-at-delivery.md)仍由受信执行端按需取得，查看设置不取钥。
- 沿用[按入口组合](261217-compose-just-run-as-a-project.md)：需要默认设置的入口带齐 Settings。直接接收完整参数的业务函数无需加载 Settings 或 CLI，运行时也不为无关插件自动读取设置。
