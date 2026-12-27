---
title: 用同一份描述介绍入口并生成帮助
id: 261227-generate-help-from-description
status: active
alignment: unaligned
createdAt: 2026-12-27T11:09:48Z
purpose: 让插件作者只维护一处用途说明，使用者从搜索转到帮助时能认出同一个入口
background: 描述和帮助分别手写会重复或分歧，命令用法、参数与示例已经有各自的声明
decision: JR 自有插件、动作和命令统一用 description 写用途，帮助由展示方结合签名、选项和示例生成
tags:
  - cli
  - documentation
  - plugins
relations: []
---

## 目的

让作者只写一次入口的用途。使用者从候选列表转到详情或命令帮助时，能根据同一份说明判断是否选对了工具。

## 背景

例如，预览和执行都接受请求文件，但预览只做预检。若只有帮助提到这个区别，按用途找工具时就看不出来；若在摘要和帮助中各写一遍，修改行为时又要同步两处。
命令的参数名、选项和[调用样本](261218-share-examples-through-public-descriptions.md)已有各自的来源，实际调用路径还会随挂载点改变。

## 决策

- 采用: JR 自有插件、动作和命令统一用 `description` 说明用途和影响选择的限制，取代手写的 `help` 字段。名称标识入口，`examples` 给出调用样本，完整操作步骤由[入口文档](261226-document-behavior-with-its-owner.md)承接。
- `--help` 是展示入口。CLI 根据当前挂载路径、签名、选项、描述和示例生成帮助。同一段说明只展示一次。调用前必须知道的前提或风险应在使用者做选择时可见。
- 区分作者字段与工具输出。由类型生成的参数说明、旧清单或制品中的帮助文本仍有独立的读取和交付约定；统一写法本身不要求删除这些信息。
