---
title: 按合并后的能力声明搜索，不读取候选动作的 Schema
id: 261226-search-declarations-without-schemas
status: active
alignment: unaligned
createdAt: 2026-12-26T17:16:54Z
purpose: 让调用方用已有条件找工具，搜索不依赖动作契约文件是否可用
background: 用 Schema 否决声明需要先读取和解释契约，且会混淆特定用途的声明与动作实际输入
decision: 搜索是普通动作，只按配置合并后的能力声明匹配，不读取候选动作 Schema，调用时再校验输入
tags:
  - actions
  - discovery
  - plugins
relations:
  - type: 修订
    target: 261226-search-effective-capabilities
    summary: 取消匹配时的契约冲突例外，使用普通配置合并
---

## 目的

只知道参考图数量和分辨率时，就能筛出提供方声明支持的用法。看详情和校验实际输入是另外的操作。

## 背景

同一动作可以被两家画室借用，4K 下各自承诺的上限不同。动作输入描述了参数的合法范围，未必表达每种用途的限制。
即使只排除确定的冲突，也得读取每个候选的契约，猜测需求和参数的对应关系。外置契约缺失时还会影响浏览。

## 决策

- 采用: 搜索是普通的 [`run` 动作](../../../plugins/dsl/docs/requests.md#单次调用)，接受查询条件并返回结构化候选。匹配只使用生效的能力声明，不读取候选动作的内联或外置 Schema。
- 组合方[按项目约定取值](261225-locate-plugin-inputs-by-convention.md)。使用方通过普通配置合并补充、覆盖或移除内容，作用于本次使用的配置，作者声明与动作契约保持原样。
- 同一组声明满足全部条件才命中。组内有明确冲突则不匹配；无冲突但缺必要信息才是未知。叠加条件时也要在同组判断。
- 例如生效声明写明 4K 可接 6 张，查 6 张就命中，查 7 张不命中。即使实际输入最多允许 4 张，搜索结果也不变。需要契约时另查详情，实际调用仍按[动作契约](../../../plugins/actions/docs/contracts.md#动作字段)校验。
