---
title: 用重复请求的共性和差异检验 DSL
id: 261215-focus-just-run-on-repeatable-requests
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:07Z
purpose: 提交前能看清每项要做什么，执行后能按项对应结果
background: 复制整条命令容易漏改参数，把函数逐层翻译成 YAML 仍难看出各项差异
decision: 用可展开的简写表达共性和变化，复杂逻辑交给动作，执行关系另行指定
tags:
  - dsl
  - just-run
  - request-management
relations: []
---

## 目的

让使用者一眼看出一组请求调用谁、共用什么、各项改了什么，拿到结果后能对应到原来的输入。

## 背景

用生图 CLI 试几组提示词，复制整条命令很容易漏改参数。换成[三个视频镜头](../../../examples/shots.yaml)也是同一个问题：参考图相同，提示词各异，只有最后一项改变时长。把找图、上传、生成的函数调用逐层翻译成 YAML，读者还是得在三份调用里找差别。

## 决策

- 采用: 以能否更容易核对等价的显式调用来判断请求简写。[变体](../../../plugins/dsl/docs/requests.md#同一动作的多组输入)让公共输入只写一次，给每项差异起名，预览能查到各值的来源。单次调用仍可直接写。
- 让动作封装协议和复杂处理。扩展 DSL 前，先看另一个场景能否用同一写法讲清楚自己的变化。
- 共用模板只复用写法。[执行关系](../../../plugins/execution/docs/scheduling.md#同批前置关系)和[调用共享](261215-share-calls-by-explicit-key.md)分别决定先后与实际执行次数。
