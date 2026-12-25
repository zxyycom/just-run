# Design

拆开共享契约和上层适配。

## Context

服务和设置为检查本机路径要加载安装逻辑，基础执行和项目读取的调用方也直接引用深层实现。参见[项目边界调查](../../docs/records/investigations/261225-review-project-boundaries.md)。

## Goals / Non-Goals

共享模块有明确的提供方，调用方通过分层入口取得所需行为。本轮不引入新的插件格式，也不发布制品。

## Decisions

### Intended Change

按[双入口决策](../../docs/records/decisions/261225-colocate-jr-and-node-entries.md)实施：以 Runtime、项目清单与路径检查为起点，调整安装、构建、托管、设置和基础模块之间的依赖。

### Resulting Impacts

同步源码导入、项目说明、构建输入和回归验证。区分仓库内源码入口与承诺独立发布的包。

## Risks / Trade-offs

同仓解析可能掩盖缺失的依赖。核对依赖图、纯运行时、安装和服务相关回归，以实际观察结果判断是否达到验收条件。

## Open Questions

无。

## Implementation Observations

- `plugins/paths` 负责路径和文件检查，安装方选择安装根；`contracts`、`execution` 分别维护动作契约与执行行为。
  构建和服务通过声明的包链接导入基础模块，Declarations 通过 Settings 公开函数校验内联声明。
- Linux x64、Node 26.8.2。用 Node 加载钩子观察路径入口、读取 Settings 清单和纯 Runtime 加载，均未引入安装器。
  `node tests/service/embed-runtime.integration.ts` 验证独立包、严格类型、事件、调度与受信连接。
- 在干净副本运行 `bun run build <新目录>`，执行 `tests/distribution/` 下的 build、cli-plugin、root-manifest、
  bootstrap 和 tool-actions 集成脚本，验证两轮构建、源码移走后的命令、试装和工具动作。
- `bun run gate --all --plugin magpie --plugin mihomo --plugin system-one` 通过 14 项，含类型、安装、托管和交付。
- [全仓复查](../../docs/records/investigations/261225-review-project-boundaries.md#插件归位后的结果)记录剩余边界。
  部分源码仍直接引用 CLI、Declarations、启动适配，双入口决策保持 `unaligned`。本轮验收不承诺所有私有包能脱离仓库单发。
