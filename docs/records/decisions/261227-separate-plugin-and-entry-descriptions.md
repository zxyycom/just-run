---
title: 插件与入口各自说明用途、示例和能力
id: 261227-separate-plugin-and-entry-descriptions
status: active
alignment: unaligned
createdAt: 2026-12-27T11:23:10Z
purpose: 让调用方分清插件整体提供什么和某个入口实际承诺什么
background: 同一插件的动作需要不同输入，把整个插件的描述和样本补给每个动作会误导搜索和调用
decision: 按候选自身声明搜索和展示，各自用可选的 docs 指向同版用法，通过所属关系查插件资料
tags:
  - discovery
  - documentation
  - plugins
relations: []
---

## 目的

使用者能看出一项说明、样本或业务承诺属于哪个候选，也能从动作或命令继续查到所属插件的资料。

## 背景

以 [System Monitor](../../../plugins/extensions/system-monitor/jr.yaml) 为例，`{gpu: false}` 可以用来试一次快照。若把它作为插件示例，再自动补给没写示例的连续采样动作，就漏了必填的 `durationSeconds`。

插件首页便于比较多种采样方式，选定连续采样后，读者更需要[把数据交给绘图动作的例子](../../../plugins/extensions/system-monitor/docs/integration.md#用只读短序列绘图)。一个链接就能直达对应章节，更多资料由正文串联。

## 决策

- 采用: 插件、动作和命令各自声明名称、[描述](261227-generate-help-from-description.md)、示例、文档入口和能力。搜索和展示只使用候选自己的信息。例如，单查一项只有插件声明的能力，插件可以命中，动作的判断是[信息不足](261226-search-declarations-without-schemas.md)。
- 插件、动作和命令各可用一个 `docs` 链接指向[同版文档](261217-deliver-offline-usage-docs.md)。章节用链接的 `#` 片段表达。文件在交付时改名，点查结果应指向该版实际交付的路径，保留章节片段。
- 插件省略 `docs` 时沿用[默认阅读入口](../../../plugins/declarations/README.md#阅读入口)。动作和命令省略时没有自己的文档链接，读者仍能通过所属关系查插件首页。
- 多处确实共用内容时，作者可[显式引用](261218-respect-data-boundaries-in-manifests.md)。使用方仍可按别名合并配置。两者都不同于从插件向全部入口隐式填值。
