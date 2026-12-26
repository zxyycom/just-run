# Design

暂定只在 `show` 不带名称时筛选已有摘要，不扩大查询范围。

## Context

JR 0.2.0 的 `plugin list` 已[迁移到 `show`](../../docs/plugins/query.md#迁移旧脚本)。以 `1282222` 的[查询范围](../../docs/plugins/query.md#选择查询范围)为准：

- `global-jr show` 查全局，`--in .` 查当前目录清单公开的入口。`--from <别名>` 改查直接依赖的原公开名，无需使用方转导。`--kind cli` 或 `--kind action` 已能限定种类。
- 已锁定的发行依赖可[临时试用](../../docs/installation/releases.md#临时试用)同源已下载的版本，不改锁。与 `--from` 并用时须指定 `--in`，`--version` 只填精确版本；不带 `--from` 时可用 `--version 别名@版本`。
- `--source` 改查单个发行源，不与 `--in`、`--from` 或 `--version` 并用。HTTPS 源会联网读取索引和发行清单。

## Goals / Non-Goals

只缩小列表，不改变可见性、依赖选版或安装行为。不处理 `deps` 的依赖列表、点名查详情或[从请求引用定位动作](../improve-plugin-authoring-and-discovery/design.md#intended-change)。

## Decisions

### Intended Change

暂定只用[入口摘要](../../docs/plugins/query.md#读取查询结果)中的 `kind`、`name`、`provider`、`version`、`description` 和查源时的 `source`。哪些字段参与匹配、如何表达条件，等实际用例明确后再定。

### Resulting Impacts

以相同范围、版本和种类的原列表为对照：不筛选时原样返回，部分命中时保留各项字段和相对顺序，无匹配时返回 `[]`。查询失败仍报错。筛选不追加详情查询、网络请求或业务模块加载。

## Risks / Trade-offs

筛选已有摘要不能减少读取发行源的开销。若选择直接依赖和种类就能定位入口，保留现有用法即可。

## Open Questions

用户在什么范围里查找哪类入口时遇到困难？现有摘要能否区分要保留的项？
