# Proposal

本计划让 JR 自有插件、动作和命令[用同一份描述生成帮助](../../docs/records/decisions/261227-generate-help-from-description.md)，并用真实入口验收插件自描述。

## Why

[搜索](../../plugins/manager/docs/search.md)按公开名和描述找入口。例如 [System Monitor](../../plugins/extensions/system-monitor/jr.yaml) 的短序列会直接返回数据表，但描述没说最长只能采样 60 秒。这个上限写在帮助和输入契约里，搜索时看不到。把帮助整段拼入描述，又会让候选列表夹杂操作步骤。

## Outcome

作者为每个候选只维护一份用途说明。使用者能按名称或用途找到插件，区分相近入口，从命令帮助看到实际用法、选项和示例，并从同版资料查到完整步骤。旧插件、旧制品和类型生成的帮助仍能按原约定读取。

## Scope

### Intended Change

- 迁移 JR 根清单、核心与扩展插件、随版 Skill 和作者示例中的手写 `help`。用途与关键限制写进 `description`，调用样本用 `examples`，完整说明随行为所属插件维护。
- 让 System Monitor、Pick Board 和核心入口实际采用适用的就地条件或专题链接。消费 `discover-plugin-capabilities` 和 `locate-entry-docs` 的契约，不在这里实现搜索、匹配或文档定位框架。

### Resulting Impacts

核对共享声明展开、命令改挂和离线交付，避免丢失调用前提、示例或链接。同步作者指引和详情读法；保留旧输入、类型生成信息及脚本自行处理帮助的行为。

## Success Criteria

- 自有声明不再手写入口 `help`；仅凭描述和命令帮助就能判断受信加载、写入或计费风险。调用签名、选项及示例输入保持有效。
- 每个核心插件在所选本地范围内均能分别按名称和描述找到。能查到 `systemSeries` 的时长上限、返回形式、实际样本和绘图章节，不把相邻入口的承诺混进来。
- 改挂后帮助只显示一次用途，示例使用当前路径；旧帮助和生成信息可读。仅持有相应制品时仍能找到必要说明与示例文件。

## Affected Owners

[根装配](../../jr.yaml)、[核心与扩展插件](../../plugins/README.md)各自的清单和随包资料、[笔记示例](../../examples/command-tree/jr.yaml)、[清单写法](../../docs/composition/manifest.md#编写入口示例)、[随版 Skill](../../skills/just-run/SKILL.md)。核对 [CLI 帮助](../../plugins/cli/README.md#给命令写帮助和示例)、[查询详情](../../plugins/manager/docs/query.md#读取查询结果)、[类型生成](../../plugins/actions/docs/contracts.md#从声明生成帮助和校验规则)与[离线资源](../../scripts/resources.ts)。
