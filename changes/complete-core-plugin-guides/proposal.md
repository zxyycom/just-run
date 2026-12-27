# Proposal

本计划让每个核心插件在源码中都有可发现的用途和可核对的最小用法。

## Why

只提供一个函数的插件也需要让人判断是否值得用。仅有 README 时，按清单查项目会漏掉它；只有清单摘要时，读者还得翻源码找调用方式。

## Outcome

给出任一核心插件目录，读者能从 `jr.yaml` 确认用途，按 README 选对公开入口，知道需要什么、如何调用以及怎样判断结果。

## Scope

### Intended Change

按[核心插件说明决策](../../docs/records/decisions/261227-describe-every-core-plugin.md)核对主线插件，补齐 Schema 和 Remote 的清单。
保留只描述项目的清单，逐项修正缺失、过时或无法指导使用的说明。

### Resulting Impacts

核对项目发现、最近清单选择、Node 导出与制包方式。由 JR 仓库维护覆盖要求，插件各自维护用法，第三方清单规则保持原样。

## Success Criteria

- 核心插件有能区分用途的名称和描述，能从项目声明定位自己的 README。单函数和嵌套项目也在检查范围内。
- 只提供模块时，项目可查、JR 入口列表为空，按文档能调用真实导出。已有命令、动作和模块的公开集合保持一致。
- 删去清单或清空描述的临时样本能暴露缺项；同一项目的两份清单只计一次。

## Affected Owners

[插件索引](../../plugins/README.md)、各核心插件根目录、[使用说明规范](../../docs/development/documentation.md)、
[文档审阅](../../scripts/docs.ts)与[声明检查](../../tests/projects/capabilities.integration.ts)。
