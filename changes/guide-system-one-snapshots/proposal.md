# Proposal

为 [#29](https://github.com/zxyycom/just-run/issues/29) 规划一份随 System One 交付的离线快照更新指南。

## Why

已有样本说明如何读取快照。首次整理数据时，读者还需要知道去哪核对来源、怎样试验候选，以及试读失败后如何保证日常查询仍可用。

## Outcome

仅凭插件包、公开命令和合成样本，能独立准备、试读、切换、回退 `modelsSnapshot` 和 `aaSnapshot`。更新任一份时另一份仍然可查。

## Scope

### Intended Change

补齐插件 README 中的任务入口、对应指南和必要合成材料。说明从获准来源手工整理到本机文件的步骤；把数据获取与日常离线查询分开。

### Resulting Impacts

复核插件包文件清单和本地链接。沿用现有 Settings 优先级及只读命令，不引入下载器、定时更新、授权账户或新校验接口。

## Success Criteria

- 两类快照各有来源、日期与字段检查步骤；分别能辨认未配置、路径缺失、JSON 无效和字段不合格。
- 候选窗口 `-1` 被拒，改为 `131072` 能在详情中看到新值。原 AA 快照仍能查；切回后恢复旧值。反向更新 AA 也可核对并回退。
- 操作只用版本化副本，失败不改变原文件和日常设置；安装包内能找到说明和样本，试读不联网。

## Affected Owners

[System One README](../../plugins/extensions/system-one/README.md)、[设置](../../plugins/extensions/system-one/docs/settings.md)、[示例](../../plugins/extensions/system-one/examples)、[分发清单](../../plugins/extensions/system-one/package.json)。
