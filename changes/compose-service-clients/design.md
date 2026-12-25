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

## Implementation Observations

- [客户端项目](../../clients/README.md)声明 Python、Rust 包文件。完整发行和独立交付均从同一清单选取，保留原生目录和协议。
- Linux x64、Node 26.8.2、Bun 1.4.4：`node --test tests/distribution/client-project.test.ts` 在移走本地发行源后核对两个包的定位、必需文件内容和无效语言。Node 24.18.0 复测通过。
- `bun run build` 后，`node tests/distribution/tool-actions.integration.ts <构建目录>` 从隔离安装目录找到两种包及代码入口。
  对构建产物执行 Python 隔离导入和 `cargo check --locked --offline` 均通过。
- `bun run gate --all --plugin magpie --plugin mihomo --plugin system-one` 通过 14/14；`bun run release --check-version` 返回 0.3.0。
  只验收本地制品，未连接真实服务或发布版本。
