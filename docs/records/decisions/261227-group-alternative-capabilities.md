---
title: 单一用法直接写能力条件，只有多种组合才分组
id: 261227-group-alternative-capabilities
status: active
alignment: unaligned
createdAt: 2026-12-27T11:23:10Z
purpose: 让作者就地说明一种用法的限制，也能准确表达多种条件组合
background: 强制为唯一用法取组名增加维护负担，合并不同用法的条件又会误报命中
decision: 单组直写，多组用 capabilities.groups 命名；Manager 按别名合并具名组，Capabilities 在同组内匹配
tags:
  - capabilities
  - discovery
  - plugins
relations: []
---

## 目的

只有一种用法时，作者直接写限制。存在多种用法时，使用者能单独调整其中一种，也能判断哪一种可以同时满足全部条件。

## 背景

短序列采样只有一种时长上限，额外取名 `default` 对使用者没有帮助。画室却可能在 4K 下最多接 6 张参考图，在 2K 下最多接 14 张。若把条件混在一起，就可能误报 4K 也能接 14 张。

`{images: {max: 6}}` 既可以表示图片上限，也可以被读成名为 `images` 的组里有个字段 `max`。用显式标记区分两者，组名还能让使用方按用途覆盖，不受排列顺序影响。

## 决策

- 采用: 插件、动作和命令在自己的 `capabilities` 中直接写一组条件。多种组合用 `capabilities.groups`，键为组名，值为该组的全部条件。若在 `groups` 旁另写条件，报错并指出声明位置。
- 插件根部的 `capabilities.actions`、`capabilities.cli` 和 `capabilities.from` 仍是入口表和别名配置，与插件自身的条件分开读取。条件名与结构字段重名时可写进具名组，例如 `capabilities: {groups: {default: {groups: 3}}}` 表示条件 `groups` 等于 3。
- [Manager](261227-match-capabilities-apart-from-discovery.md) 把直写条件作为名为 `default` 的一组，显式分组保留原名。动作或命令有就地声明时以它为准，缺省才读原入口表中对应的具名组。就地写 `capabilities: {}` 表示没有组。来源指向实际声明位置。
- 使用方在 `capabilities.from.<别名>` 下按 `plugin`、`actions.<动作名>` 或 `cli.<命令名>` 选候选，再按组名[递归合并配置](../../../plugins/manager/docs/search.md#只改一个别名)。同名值以使用方为准，其余条件、组和别名保持原样。一次查询直接传入的完整表仍[整表替换](../../../plugins/manager/docs/search.md#为一次查询替换整张表)，`null` 仍是条件值。
- [Capabilities](../../../plugins/capabilities/README.md#匹配规则) 接收合并后的具名组。叠加的查询条件须在[同一组内满足](261226-search-declarations-without-schemas.md)，匹配不读动作 Schema。
