# Design

暂定只筛选 `plugin list` 已返回的入口摘要。

## Context

`plugin list` 已支持[选择查询范围](../../plugins/README.md#选择查询范围)：可查项目、全局环境或指定源。`--project` 指定项目，`--version` 选择依赖版本，`--source` 指定单个源，与前两者互斥。查询 HTTPS 源会读取索引和发行清单。

## Goals / Non-Goals

只缩小结果集，不改变查询范围、依赖选版或安装行为。

## Decisions

### Intended Change

暂定只用[入口摘要](../../plugins/README.md#读取查询结果)已有的信息判断是否保留该项。筛选条件和参数等实际用例明确后再定。

### Resulting Impacts

筛选不额外请求数据或加载目标模块。用同一份结果核对：不筛选时原样返回，部分命中时保留各项字段和相对顺序，无匹配时返回 `[]`。

## Risks / Trade-offs

结果筛选不能减少读取源的开销。若选对范围就能定位入口，保留现有用法即可。

## Open Questions

用户在什么范围里查找哪类入口时遇到困难？现有摘要能否区分要保留的项？
