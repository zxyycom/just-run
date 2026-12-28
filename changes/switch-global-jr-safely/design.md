# Design

复用发行预取和受管链接，先把一次完整切换的范围与恢复条件定义清楚。

## Context

[版本决策](../../docs/records/decisions/261216-version-command-and-action-exports-together.md)区分下载、启用和链接。
[安装状态](../../plugins/install/state.ts)和[链接调整](../../plugins/install/install.ts)已有局部恢复。[目录升级](../../docs/records/decisions/261224-upgrade-managed-installations-in-place.md)解决的是另一种安装目标。

[环境对照](../../docs/records/investigations/261228-switch-jr-environments.md)已在 Linux 验证：显式指定本地入口和独立 `JR_HOME` 可以试用另一版而不改变日常绑定。这不涉及永久换绑，也没有验证全局命令链接的恢复。

## Goals / Non-Goals

只覆盖 JR 管理的默认绑定、声明、锁和命令链接。不改项目锁、不重启服务、不迁移业务数据，不承诺识别外部脚本的所有行为变化。

## Decisions

### Intended Change

暂缓实施永久切换。待[普通宿主包](../../docs/development/build.md#将-jr-作为普通-node-项目制包)完成跨平台验收，再按[依赖管理分工](../../docs/records/decisions/261218-delegate-node-dependencies-to-pnpm.md)核对 pnpm 的声明、锁和安装结果，以及 JR 的发行绑定、`jr.lock` 和受管链接。一次 pnpm 更新不能代替整组回退。

候选流程：

1. 只读预览全局绑定及用户指定的项目，列出当前版、候选版、来源、覆盖范围、受影响入口和证据，区分匹配、冲突、未知和移除。
2. 复用预取并保留新旧制品。切换前展示中断风险，取得确认后复核现场；不串接两次独立的卸载和启用。

### Resulting Impacts

保留恢复所需旧件和受管项前后状态，包括写死旧路径的短命令。自动恢复和主动回退都先核对当前状态；遇到并发修改保留差异与恢复材料，不覆盖他人改动。
在隔离的全局环境中注入准备、换绑和链接创建失败；切换、恢复和回退后分别从新终端核对 `jr`、`global-jr` 及短命令的实际提供者。

## Risks / Trade-offs

声明匹配不能证明脚本仍能运行。预览不加载插件，也不能把未声明的兼容性当成成功。项目是否锁定可在预览中说明，不依赖项目分派功能先上线。

## Open Questions

- 如何保留可恢复的旧件，何时允许清理？哪些链接由 JR 管理，哪些必须提示用户处理？
- 进程中断、链接被占用或恢复时发现其他写入，怎样展示可安全继续的步骤？
