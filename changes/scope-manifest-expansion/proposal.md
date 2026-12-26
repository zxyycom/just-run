# Proposal

让读取方按需要选择原值、局部展开或完整检查。

## Why

[同一个引用对象](../../docs/records/investigations/261226-manifest-field-loss.md#读取和校验的对照)放在清单顶层保持原值，放进动作的附加字段却变成数字。交付方即使保留了字段，也找不回被提前解释的值。

## Outcome

普通插件拿到自己的数据原值。使用 JR 引用的调用方能选到入口内的具体字段，按原声明位置解析路径。

## Scope

### Intended Change

核对清单使用方的取值方式，调整动作和绑定中的数据读取，补齐按名选取入口子字段的能力。

### Resulting Impacts

维持清单的根合并、命令树、完整检查与来源追踪。按别名分派命令时也只取选源字段。请求的槽位和引用语法保持原契约。

## Success Criteria

- 普通数据中的 `$ref`、`$merge`、`$/…` 和文件片段保持原值，未选分支没有文件访问。
- 已约定的引用、跨文件路径和额度仍能展开；示例和 Schema 内部引用交给原消费方。
- 坏的未选定义只在全检时报告；选中循环、越界和超预算仍失败。

## Affected Owners

[声明读取](../../plugins/declarations/manifest.ts)、[动作读取](../../plugins/actions/declarations.ts)、[依赖读取](../../plugins/sources/dependencies.ts)与[清单展开](../../plugins/dsl/README.md#读取清单里的声明)。
