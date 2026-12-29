---
title: 按数据用途选择解析约束，在交接前检查生成的 JR 文档
id: 261229-apply-document-limits-by-purpose
status: active
alignment: aligned
createdAt: 2026-12-29T10:52:38Z
purpose: 避免因元数据规模误拒构建或误判平台，在交付清单和补传附件前发现改写引起的超限
background: 依赖报告随路径长度增长，内联声明和替换附件引用也会改变接收方解析或展开的工作量
decision: 工具数据按用途校验；按最终交付内容复核受改写影响的 JR 清单，补传附件前复核改写后的整批请求
tags:
  - build
  - dsl
  - project-delivery
relations: []
---

## 目的

让构建和交付按实际依赖及平台要求判断可用性。保留 JR 文档的资源限制，在交付前发现改写引起的超限或声明变化。

## 背景

[构建对照](../investigations/261229-trace-bun-metafile-limit.md)中，同一份源码仅因临时目录更深，依赖报告就可能超过请求上限。调高共用上限只会推迟下一次失败，还会放宽用户请求的资源限制。

内联契约会增加清单大小，把变体改写成任务会加深嵌套。即使文本能解析，展开时重复计算的路径也可能耗尽预算。

即使 `jr.yaml` 原文未变，pnpm 重排 `package.json` 也可能使被引用的文件超限。选取模块时，`exports` 还可能从路径变成对象。原指针仍能展开，取到的值却不能再用作动作模块路径。

## 决策

- 采用: 由接收方按用途选择约束。工具元数据的读取和复制按自身工作量与失败方式设限，不继承 JR 请求的规模限制。
- 构建器用 [DSL 的 JSON 入口](../../../plugins/dsl/README.md#选择文档读取方式)读取 Bun 依赖报告、JR 构建记录和 Node 包元数据，交付方用 YAML 入口读取 pnpm 生产锁。解析入口检查语法和重复键，使用方核对字段、摘要或平台要求。
- 同一份 `package.json` 用作[清单数据引用](261218-respect-data-boundaries-in-manifests.md)时，按 JR 文档解析整份文件，所取内容计入展开预算。
- 构建、发布、制包和安装时，保留[应交付的字段](261226-preserve-manifest-fields-by-default.md)，按最终格式、路径和引用内容复核 JR 清单能否解析和展开。失败时指出出错对象，在交付制品或提交依赖变更前停止。
- [制包](../../../plugins/build/docs/package.md#从包清单取值)和离线交付按选取、转换后的声明核对最终展开结果。凡是实际读取包根 `package.json` 的清单，制包时都要按归档原文复核，包括通过未用定义间接读取的情况。
- 清单正文不含 `defs`。[公开命令实际挂载的本地片段](261218-preserve-composition-in-plugin-packages.md)还要按命令语法逐层核对。其他定义仍检查能否展开，不要求改写前后取值相同。
- 内联清单须能独立展开。[从作者目录安装](../../../plugins/install/docs/releases.md#从作者目录安装)时，先按最终路径检查各层缓存清单，再固定本机发行版；否则首次超限也会占用不可替换的版本号。
- 交接[已授权的本地附件](261218-separate-submission-from-input-transfer.md)时，客户端在按摘要查询缺件前核对改写后整批请求的字节数、结构和任务展开预算。服务端仍按实际绑定独立校验和授权。
