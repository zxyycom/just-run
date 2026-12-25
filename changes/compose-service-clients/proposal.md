# Proposal

让 JR 项目能按语言选择和交付服务客户端。

## Why

Python、Rust 客户端可以单独使用，交付文件却由根脚本逐项挑选。其他 JR 项目要复用客户端时也得掌握其内部布局。

## Outcome

客户端成为可发现、可单独交付的 JR 插件；原生调用者仍可只使用 Python 包或 Rust crate。

## Scope

### Intended Change

用客户端自己的声明维护随附文件和可复用动作，根发行消费同一选择。

### Resulting Impacts

保留语言包目录、HTTP 协议与调用方式，不给原生调用增加 Node 或 JR 前置。

## Success Criteria

验证独立交付的语言资源和无效选择，核对完整 JR 构建产物与源码脱离。

## Affected Owners

[服务客户端](../../docs/service/clients.md)、[资源交付](../../docs/distribution/resources.md)、[根发行](../../scripts/resources.ts)。
