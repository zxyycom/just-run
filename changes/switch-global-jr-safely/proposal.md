# Proposal

本计划对应 [#22](https://github.com/zxyycom/just-run/issues/22)：先看清全局 JR 切换会影响谁，再按确认范围切换或退回。

## Why

终端默认版、短命令执行的文件和具名实例下次启动的宿主可以不同。[换源](../../plugins/install/docs/releases.md#更换发行源)若先移除旧绑定，再启用新版，后一步失败时只改回默认值救不回旧命令。

## Outcome

用户能离线比较指定环境和项目的实际去向，只换默认指针，或另行确认迁移旧入口、换绑全局发行版。中断后能从独立入口核实并恢复，成功后能主动回退；证据不足时保留现场并指出差异。

## Scope

### Intended Change

- 沿用[受管选版](../../docs/records/decisions/261230-select-trusted-jr-before-launch.md)和[按影响切换](../../docs/records/decisions/261230-switch-global-jr-by-affected-state.md)。由 `select-project-jr`（#21）提供受信安装、稳定双入口、独立管理入口和只读选择。准备、加入可选集合与切换默认分别确认。
- #22 负责预检、确认、指针发布和回退。仅显式选择的全局别名、声明、锁及已部署链接进入多项变更。
  复用 `bind-global-command-entry` 的全局入口生成规则和 `preserve-global-link-ownership` 的目标与撤销保护，另判旧协议能否迁移。
- 不改项目依赖、PATH、外部脚本或安装目录内容，不启停服务、迁移状态或重绑任务。

### Resulting Impacts

默认值影响共用部署的各个 Home；绑定变更还可能影响其他命令、动作及实例。安装管理须协调实际重叠的读写、启动和恢复，保护未选项、在途调用和原单，保留仍需使用的旧件。普通启动只核对所需状态。

## Success Criteria

1. 预检、取消和无差异操作零写入。逐项列出前后身份、提供方、移除、冲突、未知、未评估范围和恢复前提；快照变化或不确定时不出具有效确认。
2. 固定可选集合，只换指针后，项目锁定版和范围选择不变，无要求者、受管全局入口及接到它的短命令跟随。无 pnpm 调用或链接重写；回退不撤销集合变化。
3. 明确换绑时只改已确认项。归属可证但分派不明的链接不自动迁移；下次服务来源变化而缺授权、兼容或隔离证据时，整组在生效前停止。
4. 交错读写与中断后，参与者只取到完整旧态、新态或明确阻断。恢复和主动回退不覆盖外来改动，恢复旧值也使旧确认失效。新终端实测与预检相符。

## Affected Owners

- [Launcher](../../plugins/launcher/README.md)、[Manager](../../plugins/manager/README.md)：受管入口交接、管理操作与诊断。
- [Install](../../plugins/install/README.md)、[Sources](../../plugins/sources/cache.ts)、[Paths](../../plugins/paths/file-lock.ts)、[pnpm](../../plugins/pnpm/README.md)：安装写入、绑定读取、互斥、链接与恢复。
- [具名实例](../../plugins/service/docs/operations/instances.md)、[状态恢复](../../plugins/service/docs/operations/recovery.md)、[宿主兼容](../../docs/composition/manifest.md#核对-jr-宿主版本)和[入口验收](../../docs/testing/entrypoints.md)：核对启动来源、使用边界和实测证据。
