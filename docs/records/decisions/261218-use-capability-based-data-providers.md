---
title: 让数据插件按统一能力契约互换
id: 261218-use-capability-based-data-providers
status: active
alignment: unaligned
createdAt: 2026-12-18T18:14:41Z
purpose: 让业务插件按需操作和共享数据，不绑定某个存储实现
background: 各插件自定义读写和释放规则难以互换，统一基类又会限制只读或异构实现
decision: 数据插件统一操作语义并管理数据寿命，使用者管理所持引用，官方提供默认实现而不要求继承
tags:
  - data
  - just-run
  - lifecycle
  - plugins
relations: []
---

## 目的

让同一份业务逻辑能读写兼容的数据提供方，同时明确谁能发布新数据、谁持有引用、谁决定何时回收。

## 背景

采集、统计和界面插件可能操作同一份数据。采集停止后，界面还可以展示最后一份有效结果。若每个业务插件都定义自己的引用和释放规则，更换存储就要重写消费方；若要求继承同一实现，又会限制只读和跨语言提供方。

## 决策

- 采用: 数据插件负责所提供数据的操作与寿命，按能力声明遵守共同的动作语义。消费方只依赖所需能力，由使用方选择兼容实现。官方提供默认数据插件和可复用实现，第三方无需继承它。
- [装配环境](261218-manage-instance-lifetimes-by-environment.md)管理提供方实例，消费方释放自己取得的引用。释放一份引用、请求销毁数据和关闭提供方是三件事。内存中长期可用不表示重启后仍可恢复。
- 数据结构沿用 [Schema 契约](261218-respect-data-boundaries-in-manifests.md)，变化通知复用[事件能力](261218-separate-subscriptions-from-admission.md)。业务插件负责产生和解释业务值，JR 无需统一管理所有数据的存储布局。
