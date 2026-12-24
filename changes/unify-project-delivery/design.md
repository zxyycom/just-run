# Design

复用现有依赖选版和制品校验，让首次安装与升级共用文件归属和切换规则。

## Context

[项目管理命令](../../plugins/just-run/project/jr.yaml)已提供安装、启用、更新和链接。[更新逻辑](../../src/install.ts)按使用方及依赖别名操作，现有[安装测试](../../tests/installation/sources.test.ts)验证失败后旧锁与命令仍可用。新入口还需在没有全局 JR 时处理整个安装目录。

## Goals / Non-Goals

首版覆盖单装 JR 和应用的显式原地升级。压缩包的生成、离线还原与双目录验证由 `deploy-locked-project-offline` 承接。服务换版与数据迁移仍由管理员另行处理。

## Decisions

### Intended Change

- 按[目录安装决策](../../docs/records/decisions/261224-install-from-sources-or-one-archive.md)提供独立的 `install.mjs`。用 `node install.mjs --source <发行清单> --dir <目标>` 安装 JR，`--from <压缩包>` 选择归档。离线包自身带入口，第一次使用无需另取脚本。
- 在线安装 JR 读取发行清单；应用由打包方按项目锁准备文件。默认插件由 JR 构建选择，项目中的 Node 依赖仍归 pnpm。区分受管制品与特定功能的外部工具，不为单个插件硬编码安装分支。
- 按[原地升级决策](../../docs/records/decisions/261224-upgrade-managed-installations-in-place.md)区分空目录首装与已有安装的显式升级。对照旧清单确认归属，在独立位置校验新版与现有覆盖，切换失败可恢复。更新本次安装不重写其他项目的锁。

### Resulting Impacts

- 分别用纯 JR 和带插件的应用试装两版。确认入口路径稳定，新增文件可用，退役的受管文件不再生效。现场覆盖、用户文件和自定义数据目录保留，撤销覆盖后能读到新版默认值。
- 用错误目标、用户文件冲突、缺件和中途失败验证旧版仍能执行，原有绑定及数据未变。复跑现有依赖更新与命令链接测试。
- 不装 Python 和 FFmpeg 也能安装 JR、查询帮助和运行无关动作。只有实际需要外部工具的功能才提示缺件；离线安装不触发下载。

## Risks / Trade-offs

应用可能自定义数据位置，安装清单不能把目录里的所有文件都当成可替换制品。保留旧绑定需要的原件，避免覆盖仍在使用的服务实现。

## Open Questions

首版要求停止进程后升级。跨平台进程占用和强制中断后的现场恢复仍需在对应平台验证。

## Implementation Observations

在 Linux x86_64、Node 26.8.2 上验证[清单与归档](../../tests/installation/delivery-archive.test.ts)和[目录切换](../../tests/installation/managed-delivery.test.ts)。故障注入覆盖切换失败后恢复原路径、回滚也失败时保留旧目录与诊断。已有项目更新与应用目录升级保持独立。

同一完整构建用本地发行清单和自带入口的归档分别安装纯 JR。在相同文件创建权限下，递归比较两个安装根及 `manifest.json` 一致。用 `install.mjs --from` 显式升级后，未受管文件保留，命令帮助可用。该对照未使用远程发行服务。
