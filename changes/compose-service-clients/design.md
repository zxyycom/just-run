# Design

让 JR 项目能按语言选择和交付服务客户端。

## Context

Python、Rust 客户端可以单独使用，交付文件却由根脚本逐项挑选。其他 JR 项目要复用客户端时也得掌握其内部布局。

## Goals / Non-Goals

用客户端自己的声明维护随附文件和可复用动作，根发行消费同一选择。

## Decisions

### Intended Change

JR 动作按语言定位客户端开发包，输出可供下游消费的清单与路径。由客户端维护交付资源，根项目选择是否携带。

### Resulting Impacts

保留语言包目录、HTTP 协议与调用方式，不给原生调用增加 Node 或 JR 前置。

## Risks / Trade-offs

文件齐备不能证明服务连通性；区分客户端资源消费、语言包验证和跨进程联验。

## Open Questions

无。
