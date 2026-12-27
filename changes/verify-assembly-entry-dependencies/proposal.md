# Proposal

本计划复核 Launcher 和 Distribution 的依赖，并用它们把调整后的核心插件重新组合成 JR。

## Why

启动器负责给 Manager 配齐可选实现，Distribution 给 Build 增加离线打包。按源码导入次数删依赖可能让完整命令缺件；只在根仓库试跑又会掩盖独立使用时多装的组件。

## Outcome

独立调用方能按说明只选 Manager 查询或普通 Build。完整 JR 仍能分派项目与全局命令、运行作者请求、打包工具和制作离线包。维护者能据此解释两处组合分别增加了哪些依赖。

## Scope

### Intended Change

从 Launcher 的生产依赖和 Distribution 的动作转发入手，对比独立入口与默认组合，精简经对照确认多余的依赖和转发。

### Resulting Impacts

同步实际受影响的包清单、锁、根装配、资源映射和独立使用说明。保留既有命令、动作身份及安装布局。

## Success Criteria

- 仓库外能在缺少安装器和执行端时查询、分派独立脚本。补入完整启动组合后，结构化命令、作者请求、设置和安装操作均能执行。
- 普通构建独立于 Delivery；完整组合能交付离线包。命令按约定处理作者请求，随版构建动作直接执行内置目标。
- 核对两种入口的实际加载、生产安装与制品内容。对每项疑似冗余依赖或转发，给出删减依据或能说明保留价值的使用场景。

## Affected Owners

[启动策略](../../plugins/launcher/README.md)、[Manager](../../plugins/manager/README.md)、[Distribution](../../plugins/distribution/README.md)、
[Build](../../plugins/build/README.md)、[Delivery](../../plugins/delivery/README.md) 与[根装配](../../docs/architecture/assembly.md)。
