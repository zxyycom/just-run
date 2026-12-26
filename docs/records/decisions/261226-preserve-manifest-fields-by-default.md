---
title: 交付清单默认保留字段，只按明确规则删除或映射
id: 261226-preserve-manifest-fields-by-default
status: active
alignment: unaligned
createdAt: 2026-12-26T16:34:45Z
purpose: 插件新增声明时，无需先让构建、发行和安装工具逐个认识新字段
background: 按已知字段重建清单会丢掉插件扩展数据，即使制包时保留，读取发行清单或锁时也可能丢失
decision: 交付链路默认保留清单字段及其值，只按目标和字段位置显式删除或映射，数据含义由消费插件解释
tags:
  - plugins
  - project-delivery
  - project-manifest
relations: []
---

## 目的

插件作者加一个字段，使用方换成同版本的发行制品后仍能读到同一份数据。交付工具不需要随每个插件的字段变化一起升级。

## 背景

例如，画室用自定义字段声明 4K 下最多接 6 张图。只复制已知字段时，源码里能查到的上限可能在发行或按锁恢复后消失。
单独放行搜索字段，只能解决这一个插件的问题。按[插件输入的分工](261225-locate-plugin-inputs-by-convention.md)，理解上限的是搜索插件，不是发行工具。

## 决策

- 采用: 以清单数据为起点，构建和发行只指定哪些内容要删除、哪些要映射。没有对应规则的字段默认原样保留，包括顶层和保留对象内的扩展字段。原样指键、值、类型和嵌套结构，不要求保留 YAML 排版。
- 规则针对交付目标和具体位置。例如[制包时](../../../plugins/build/docs/package.md)移除顶层作者命令和未选入的[开发绑定](261225-scope-dev-plugins-to-delivery.md)，将编译过的模块路径换成制品路径。不能递归删除其他对象中同名的 `commands`，也不把普通字符串当文件收集。
- 发行描述、[版本锁与安装清单](261216-version-command-and-action-exports-together.md)之间的转换不得再次按已知字段筛选。用交付工具不认识的字段核对：首次安装和按锁恢复后都能读到相同数据，同时明确排除的内容没有回来。
- 作者也可能使用 `source` 或 `platform`。在[锁内分开存放](../../../plugins/sources/README.md#已有锁或包时)附加声明和锁自身的信息，还原时回到原位置。没有附加数据时沿用旧锁的序列化顺序，因为仅改变键序也会让[旧缓存](../investigations/261226-manifest-field-loss.md#旧锁的缓存身份)失去命中。
- 字段保留不改变[入口的公开范围](261226-expose-only-declared-entries.md)，也不要求查询摘要返回整份清单。锁的来源、版本和制品校验仍按各自契约执行。
