# Design

用解析后的引用判断操作，用原始 YAML 节点保留用户数据。

## Context

[`dependencyRef`](../../plugins/sources/references.ts) 只返回选源需要的值。`manifestState.change` 按引用判断变化，`render` 的整节点替换分支只带回 `dev`。

## Goals / Non-Goals

让编辑结果符合原有引用语法。哪些字段可用于 `package` 或 `release` 仍由来源解析方决定。

## Decisions

### Intended Change

| 调用路径 | 编辑方式 |
| --- | --- |
| `use` 直接指定路径，尚无锁 | [`fetchTarget`](../../plugins/install/install.ts) 会生成相对地址。确认指向同处后，对象只改 `module`，字符串只改标量 |
| `use` 具名版本、`update --latest` | 沿用具名引用的 `source`、`version` 局部编辑和版本简写；已有匹配引用沿用原文 |
| `add`、`remove`、包操作 | 按管理方确认的别名新增或删除。保留共用包的歧义检查；包版本仍由包管理器管理 |
| [离线交付](../../plugins/delivery/releases.ts) | 发行依赖改为快照路径，移除已消费的具名来源和版本，保留适用的绑定数据；未交付的别名按选择删除 |

### Resulting Impacts

修改仅限直接可编辑的节点。引用或合并使改动波及其他绑定、或换源后无法判断配置能否保留时，要求手改来源。
重新解析并核对目标与其他别名，再走 [`saveState`](../../plugins/install/state.ts) 的并发检查与回退。

## Risks / Trade-offs

已有锁可能复用原路径而绕过出错分支。用无锁首用验证真实改写，再用已有锁验证重复操作。

## Open Questions

无。
