---
title: 以独立 Node 包交付 Settings 的运行能力
id: 261224-deliver-settings-as-node-package
status: active
alignment: aligned
createdAt: 2026-12-24T09:08:25Z
purpose: 插件作者显式导入 Settings 即可使用同一份设置声明，不必重复维护解析器的打包逻辑
background: 随仓相对导入不能直接交给独立插件包，逐个生成副本让六个插件同时承担同一份交付职责
decision: Settings 作为默认插件随 JR 交付命令和同版本的 Node 包，业务入口显式导入，使用方按项目锁定依赖
tags:
  - node
  - plugins
  - project-delivery
  - settings
relations: []
---

## 目的

让插件和独立 Node 应用用同一套设置接口。业务作者只需维护自己的声明和显式依赖，使用者可以按需选择命令行或程序入口。

## 背景

[统一取值](261224-unify-plugin-settings.md)解决了运行时如何取得配置，但从仓库内相对导入解析器的入口，搬到插件包中就找不到原文件。五个媒体插件和对象存储因此都要生成包内副本，还要声明解析器的依赖。这使一次实现调整可能要求所有消费插件同时修改构建逻辑。

[现有交付规则](261218-preserve-composition-in-plugin-packages.md)允许插件包依赖普通 Node 库，也要求独立命令带齐所需实现。以库为交付单位能同时满足这两类消费者。[JR 根项目](../../../jr.yaml)已经挂载 Settings 管理命令。让同版运行库随 JR 到达用户手里，可以免去另找匹配版本的步骤。

## 决策

- 采用: Settings 是 JR 默认插件。完整 JR 发行版同时提供管理命令和可单独安装的 Node 包。包版本取自 JR 发行版本，无需单独定版或发布到 npm。包提供设置解析、管理和受信取值接口，并负责自身运行依赖。
- 需要设置的业务入口显式导入包。项目按[自己的依赖锁](../../../plugins/install/docs/dependencies.md#恢复已有依赖)恢复版本，升级 JR 不替换项目已锁定的包。独立 Node 应用运行时无需安装 JR 或管理命令。
- 插件清单和业务入口共用[一份声明](261224-derive-settings-files-from-one-schema.md)。声明供工具发现和校验，业务入口自行决定何时读取设置。仅接收完整参数的入口保持独立。
- 插件包声明普通运行依赖，独立命令按入口带齐实现。判断交付是否成立，以移走作者目录后的安装、改挂和执行结果为准。
