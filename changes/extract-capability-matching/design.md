# Design

按调用方手中已有的数据区分一次匹配与完整搜索。

## Context

[搜索决策](../../docs/records/decisions/261226-search-declarations-without-schemas.md)约定声明匹配；
[入口依赖原则](../../docs/records/decisions/261226-compose-capabilities-without-a-project-model.md)允许直接传值、导入固定算法。

## Goals / Non-Goals

复用匹配规则和判断依据。沿用现有命令和请求语法，保持候选发现、配置位置与版本选择在原入口。

## Decisions

### Intended Change

- 新增主线插件 `plugins/capabilities`。只读动作与 Node 函数 `match({groups, match})` 接受具名组和条件对象或对象数组，返回单个候选的 `{status, groups}`，包含未命中依据。
- Node 调用方用 `capabilityMatcher(match)` 复用同一批条件，逐项传入生效声明和可选诊断路径。Manager 通过包入口使用它，保留状态筛选和来源定位。
- Manager 继续处理作者与使用方的配置合并。需要判断多个候选时，沿用普通请求的多组输入或程序循环。

### Resulting Impacts

使用现有独立动作制包路径交付清单与实现，补齐开发清单、锁和选测。按插件职责维护说明，验证隔离依赖与随版调用。

## Risks / Trade-offs

共用大模块可能让动作离开安装目录就无法运行。应只复制新插件目录验证。对比搜索与独立调用时，区分候选的判断与搜索的返回策略。

## Open Questions

无。
