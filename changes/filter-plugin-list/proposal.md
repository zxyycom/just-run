# Proposal

本草案讨论选定查询范围和入口种类后，是否还需要由 `show` 筛选公开入口摘要。

## Why

在项目或全局环境中，[`search`](../../plugins/manager/docs/search.md) 已能按名称、说明或能力声明查找本地插件、公开动作和根命令。
它不查[发行源](../../plugins/manager/docs/query.md#查询发行源)，返回的也是带匹配依据和点查参数的候选。查发行源或需要保留 [`show` 原摘要](../../plugins/manager/docs/query.md#读取查询结果)时，调用方直接筛选数组是否够用？

## Outcome

用外部项目的实际查询和期望结果，判断 `search` 或调用方筛选数组能否满足需要。若仍需在 `show` 中筛选，命中的入口应保留原摘要和相对顺序；不加筛选时结果不变。
