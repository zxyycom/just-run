# Design

由调用方选择读取深度，把选择传到引用和合并之前。

## Context

[`expandFields`](../../plugins/dsl/index.ts) 能选顶层字段和导出组。`entryFields` 把具名表延迟到按名取值；
[取值时](../../plugins/dsl/expansion.ts)仍展开整项。`manifestChild` 对动作的其余子项回退到 `value`，使插件私有的引用被当作 JR 引用。

## Goals / Non-Goals

保持[取值与解释的分工](../../docs/records/decisions/261225-locate-plugin-inputs-by-convention.md)。读取普通对象和选择 JR 声明是两种需求，插件字段的位置由项目约定。

## Decisions

### Intended Change

| 调用方需要的结果 | 使用方式 |
| --- | --- |
| 文件中的原值 | 直接传对象，或用 [`readDocument`](../../plugins/dsl/document.ts) 后取值 |
| 依赖来源、入口身份和特定字段 | 从 `readDependencies`、`actionFields` 等调用点传入选择。在 `entryFields` 的延迟取值中保留子选择，按同一范围处理引用和各合并分支 |
| 完整清单与引用清单 | `inspect`、构建与制包保留 `expandManifest` 或 `manifestReferences` 的全检和未用定义检查 |

在[动作和绑定声明](../../plugins/dsl/manifest.ts)中，按既有语法展开模块、契约整值、额度、槽位等已约定输入，其他数据原样交给调用方。
展开范围由语法和本次取值决定；字段即使未经展开也应随完整清单保留。

### Resulting Impacts

命令树使用自己的递归语法，内联子命令和同名参数继续生效。保留跨文件来源、缓存、判环和共享预算。
Manager 的 `exec --from` 在读取使用方的运行版本和依赖时，按键取绑定值，避免同时打开未使用动作的契约文件。
`discover-entries-on-demand` 选择摘要字段，本计划提供选择机制；构建和随版路径用它验证交付前的原值。

## Risks / Trade-offs

不能对所有 `declaration` 位置统一截断：例如 `uses` 中名叫 `help` 的额度仍可引用定义。
以[清单 DSL 用例](../../tests/projects/manifest-dsl.test.ts)区分语法位置，在同一输入中同时放入应展开的额度和应保留的插件数据。

## Open Questions

无。
