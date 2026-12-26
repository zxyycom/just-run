---
title: 显式引用数据，由对应插件解释内容
id: 261218-respect-data-boundaries-in-manifests
status: active
alignment: aligned
createdAt: 2026-12-18T03:38:40Z
purpose: 让清单复用已有元数据和契约，保留数据本身的解释规则
background: 自动继承特定文件会隐藏来源，递归展开对象又会改写 JSON Schema 内部的引用
decision: DSL 只负责按声明取值，Schema 插件统一处理动作、结果和回调契约
tags:
  - dsl
  - just-run
  - project-manifest
  - schema
relations: []
---

## 目的

让作者复用一份已经维护的元数据或契约，使用者能从声明追溯它来自哪里、由谁解释。

## 背景

自动从相邻的 `package.json` 补齐字段，会让移动清单改变项目含义。把数据中的每个 `$ref` 都当作 JR 引用，又会把 JSON Schema 的内部指针错误地指向项目清单。

## 决策

- 采用: 按[声明所在位置](261217-separate-declaration-expansion-from-calls.md)显式选择文件和其中的数据。名称、版本与描述可直接引用已有 JSON 或 YAML 字段，无需为某种包清单增加隐式继承规则。读取数据不执行目标代码。
- [组合方](261225-locate-plugin-inputs-by-convention.md)选择本次要展开的字段。比如查依赖需要辨认绑定的键名和来源，却不需要展开同一对象中的动作契约。项目自定义数据即使看起来像引用，也留给消费它的插件解释。
- 在动作和回调的 `schema`、`resultSchema` 位置，DSL 可以引用整份契约，取得契约后停止解释内部字段。内联、外置与[声明生成](../../../plugins/actions/docs/contracts.md#从声明生成帮助和校验规则)的契约交给同一 Schema 插件，内部引用按 JSON Schema 规则解释。
- 由运行时决定何时校验。普通输入直接检查；按需取值时检查实际结果；回调在调用时检查实参与返回值。复用声明本身不会触发调用。
