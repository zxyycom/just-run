# Proposal

为 [#29](https://github.com/zxyycom/just-run/issues/29) 规划一份随 System One 交付的离线快照更新指南。

## Why

安装后从空目录开始，读者既要找到同版样本，也要知道如何从获准资料整理新文件。直接改写正在使用的快照，一处字段错误就可能让日常查询失败。

## Outcome

仅凭完整插件包或独立命令、公开入口和随附的合成样本，能独立准备、试读、切换和回退 `modelsSnapshot` 与 `aaSnapshot`。更新任一份时另一份仍然可查。

## Scope

### Intended Change

由 System One 维护离线更新指南，复用两份合成样本。README 说明怎样定位随版资源，`models` 和 `benchmarks` 的帮助分别指出快照设置与指南。把资料整理、单次试读和日常启用分开。

### Resulting Impacts

同步插件包文件清单、独立命令资源映射和设置说明。从包外核对两条查询的主体用法、指南链接、示例路径与回退结果。沿用现有查询和设置优先级，不新增下载、自动更新、账户授权或校验接口。

## Success Criteria

- 两类快照各有来源、日期与字段检查步骤；分别能辨认未配置、路径缺失、JSON 无效和字段不合格。
- 候选窗口 `-1` 被拒，改为 `131072` 能在详情中看到新值。原 AA 快照仍能查；切回后恢复旧值。反向更新 AA 也可核对并回退。
- 操作只用版本化副本，失败不改变原文件和日常设置；安装包内能找到说明和样本，试读不联网。

## Affected Owners

- 用法：[README](../../plugins/extensions/system-one/README.md#找到随版示例)、[更新指南](../../plugins/extensions/system-one/docs/snapshots.md)、[设置说明](../../plugins/extensions/system-one/docs/settings.md#受信本机设置)与[示例](../../plugins/extensions/system-one/examples)。
- 入口与交付：[命令声明](../../plugins/extensions/system-one/jr.yaml)、[包文件清单](../../plugins/extensions/system-one/package.json)、[独立命令资源](../../plugins/extensions/system-one/resources.yaml)。
