---
title: 让设置的使用方选择动作执行端
id: 261229-compose-settings-with-an-executor
status: active
alignment: aligned
createdAt: 2026-12-29T06:50:40Z
purpose: 在独立 Node 应用和已有宿主中沿用同一套按需设置与授权规则
background: 给默认入口传入取值函数能改变运行时行为，却不能保证构建时排除全局加载器；改用普通分层又会改变配置语义
decision: 在同一包中提供显式装配入口，保留请求与回调规则，由调用方提供执行能力；独立使用时保留全局默认装配
tags:
  - composition
  - settings
relations: []
---

## 目的

用户在受信设置里写一次 `quality: {$policy: 42}`。使用插件的程序能选择由谁运行 `policy`，不用自己实现字段覆盖、按需取值和结果校验。

## 背景

[默认入口](261226-resolve-settings-actions-at-default-entry.md)让独立脚本能直接计算设置。在[静态值对照](../investigations/261228-compare-hosted-plugin-artifacts.md)中，只读一个数字的完整发行件也带入了全局加载器，托管预览因此失败。
传入取值函数能替换运行时调用，[不能保证构建时排除默认加载器](../investigations/261229-verify-hosted-settings.md#settings只换导入入口)。

只用普通分层会把动作当成数据。改用裸包能改变接入结果，却不能让[另建的本地调用](../investigations/261229-trace-settings-execution.md)沿用宿主的绑定和额度。

## 决策

- 采用: [Settings](../../../plugins/settings/docs/development.md#从-node-调用) 在同一包内分开提供显式装配和默认装配。显式入口识别完整的取值请求和回调，只使用调用方提供的执行函数。主入口为独立使用者补上受信全局项目的本地执行能力。
- Settings 决定[何时求值](261225-select-settings-by-demand.md)，负责校验字段、隔离传递的 JSON，并按[消费方授权](261225-authorize-default-callbacks-by-consumer.md)选择回调、核对调用方契约。执行端负责目标的绑定、调用及目标契约。
- 只有用到需要计算的字段或实际调用回调时才需要执行能力。缺少执行端时明确失败；预检、普通值和已被覆盖的取值请求仍可独立使用。
- 需要让取值沿用[宿主环境](261218-select-execution-by-environment.md)时，由受信装配方把核准的请求对应到[已绑定的子调用](261216-freeze-hosted-bindings-per-submission.md)。固定的是实现，设置值仍在需要时读取。请求副本说明要做什么，本身不授予调用权限。
  例如 [Magpie 状态查询](../../../plugins/extensions/magpie/docs/status.md)用私有槽位承接一次只读取值，业务调用者只能请求查询。
