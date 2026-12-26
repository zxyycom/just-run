---
title: 区分浏览公开入口、查详情和验证制品
id: 261226-separate-entry-browsing-from-artifact-checks
status: active
alignment: unaligned
createdAt: 2026-12-26T17:49:26Z
purpose: 让使用方先看到可见入口，再按所需详情读取契约
background: 把完整校验放在枚举之前会重复读取契约，一个文件缺失还会挡住同版的其他入口
decision: 浏览保留选源与公开范围的检查，点查按目标读取契约，安装和调用仍校验实际制品
tags:
  - discovery
  - plugins
  - project-delivery
relations: []
---

## 目的

同一项目提供两个动作时，甲的契约文件缺失，使用方仍能列出两个动作并查阅乙的详情。查甲的详情时，应指出缺失的文件。

## 背景

[按名称选择绑定](261218-resolve-only-required-bindings.md)可以减少无关项目的读取，却不能解决同一项目内的额外工作。
[读取对照](../investigations/261226-manifest-field-loss.md#列表何时读取动作契约)中，按锁列出一个动作先校验制品，再为生成摘要解析契约，同一文件读了两次。只裁剪返回值，读取和失败都已发生。

## 决策

- 采用: 浏览本层、全局和直接依赖的[公开入口](261226-expose-only-declared-entries.md)时，先确定来源、版本和可见名称。来源冲突、错误挂载和重名会改变结果，须当场报告。
- 按锁浏览仍须[核对缓存中的锁和清单](../../../plugins/sources/README.md#只浏览入口或查一个详情)。完整内容参与缓存身份核对，包括内联数据；这一步只比较内容，动作契约由点查或调用它的插件解释。
- 在展开引用之前选择所需字段。列入口和[按需求搜索](261226-search-declarations-without-schemas.md)不取动作契约；查详情只取目标需要的声明。一个文件同时提供摘要和契约时，可以读取摘要所在的片段。
- 浏览回答的是“选中了哪个版本、它公开了什么”。安装、构建和调用仍按各自的契约检查实际文件、输入和执行条件，不能把浏览成功当作制品已通过验证。
