# Design

让默认入口显式使用 Settings，继续由插件解释业务参数。

## Context

[媒体预设](../../docs/records/decisions/261219-resolve-media-presets-before-rendering.md)规定显式值、预设和硬限制的组合方式。

## Goals / Non-Goals

共用解释器路径，保留业务默认参数与运行约束。服务端授权和系统监控轮转不属于用户偏好。

## Decisions

### Intended Change

共用 `python` 字段仅允许受信层和原环境映射。项目命令与动作通过同一实现读取，配置缺省时仍选平台解释器。

### Resulting Impacts

插件包显式依赖[随 JR 交付的普通 Node 包](../../docs/records/decisions/261224-deliver-settings-as-node-package.md)，独立命令内联运行代码。

## Risks / Trade-offs

读取解释器设置时不能受当前目录劫持。修改预设后仍须由业务代码执行输出限制。

## Open Questions

无。不同工具的算法参数不自动共用。

## Implementation Observations

Linux x86_64，Node 26.8.2、Bun 1.4.4。合并工作区运行 `bun run gate --all` 通过 11/11。

- 复核修正 Pick Board 端口传递与会话解释器的选取时机。原生进程排队、退出、闲退和媒体 stdin 联验通过；四份适配器与源逐字节一致。图片 34 项 Python 测试及 Pick Board 13 项用例通过。
- 隔离副本用 pnpm 11.9.0 离线冻结安装，五个插件分别构建、打包；移走作者目录后重挂 `picture`，先覆盖再撤销恢复 `shared:user`。实际 WebP 回执质量 91；独立命令无 Bun，显式请求得到 69。其他独立命令核对帮助。
- 同源说明见[原生进程](../../docs/plugins/native-processes.md)。系统监控轮转、服务实例和部署授权仍属各自部署策略。未运行依赖 FFmpeg、Matplotlib 的完整任务，端口选择用替身验证。
