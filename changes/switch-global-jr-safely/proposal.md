# Proposal

本提案规划 [#22](https://github.com/zxyycom/just-run/issues/22)：让用户预览全局默认 JR 的切换影响，按确认范围生效，并能恢复原入口。

## Why

[更换发行源](../../plugins/install/docs/releases.md#更换发行源)可能需要先撤销旧绑定，再启用新版和重建链接。第二步失败时，单次操作的恢复救不回第一步。即便 `jr` 已经换版，短命令也可能仍指向旧文件，而具名实例下次启动读的是全局发行锁。

## Outcome

用户能在不运行项目代码的条件下预知哪些调用会从旧版改用新版，确认后离线切换默认版；准备失败仍能用旧版，提交中断能从独立入口恢复，成功后也能主动退回原版。

## Scope

### Intended Change

- 复用 [#21 的本机受信安装和稳定入口](../../docs/records/decisions/261230-select-trusted-jr-before-launch.md)。#22 负责只读预检、明确确认、切换默认指针及恢复。版本、`JR_HOME`、工作目录分别选择；开发和临时用法只展开参数，不持久切换。
- 默认只换指针。仅在用户明确要求且预检证明必要时，协调指定的全局绑定、声明、锁和受管短命令变更。准备、加入自动选版集合与改变默认分别生效，集合变化后重做预检。
- 不接管项目依赖、目录原地升级、PATH、外部脚本、服务启停、任务换绑或状态迁移。

### Resulting Impacts

预检要区分实际宿主、命令提供方和服务下次启动来源，分别报告项目选择、`runtime`、固定路径和旧件保留要求。写入、自动恢复和主动回退都必须识别其他写入者，并给出可继续处理的现场证据。

## Success Criteria

1. 离线预检覆盖指定全局环境和显式列出的项目，逐项列出前后身份、证据、移除、冲突、未知、写入清单和恢复前提。取消、校验失败或授权不足不改变现场。
2. 两版已就绪且受管入口稳定时，只换默认版不调用 pnpm，不改声明、依赖锁、模块或启动文件。新进程中，项目锁和范围仍按 #21 选版，无要求者跟随默认；坏项目内 `global-jr` 可绕过项目。实际宿主仍精确检查所选路径的 `runtime`。
3. 显式换源或重建链接不会先卸载旧版；未选项、同名外来文件、在途调用和服务原单保持原状。未单独确认的服务下次启动来源变化必须被阻断。
4. 注入失败、中断及并发改写后，要么核实已恢复，要么指出未恢复项并保留差异和旧件。成功切换及主动回退后，从新终端分别验证两个入口与受影响短命令的实际提供方。

## Affected Owners

- [Launcher](../../plugins/launcher/README.md) 和 [Manager](../../plugins/manager/README.md)：复用选版、解释和全局管理入口；向用户展示预检和结果。
- [Install](../../plugins/install/README.md)、[Sources](../../plugins/sources/cache.ts) 和 [pnpm](../../plugins/pnpm/README.md)：识别受管范围，协调准备、互斥、写入及恢复。
- [共享实例](../../plugins/service/docs/operations/instances.md)、[恢复约定](../../plugins/service/docs/operations/recovery.md)和 [runtime 契约](../../docs/composition/manifest.md#核对-jr-宿主版本)：核对兼容和授权边界。按[测试策略](../../docs/testing/strategy.md)分层验收。
