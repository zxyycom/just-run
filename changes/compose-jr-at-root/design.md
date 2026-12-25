# Design

根项目直接组合插件。

## Context

项目管理、本地执行和托管位于 just-run 分组，启动策略分散在构建、管理和入口适配中。

## Goals / Non-Goals

JR 由根清单直接组合普通插件。源码启动与独立制品共享选择规则，保持安装版使用契约。不改变用户安装或发布远端制品。

## Decisions

### Intended Change

按[能力归属](../../docs/records/decisions/261225-own-jr-implementation-by-capability.md)实施。提升 manager、local、service，拆分启动、分派、输入和终端处理。根项目维护自身检查与说明。

### Resulting Impacts

调整导入、源码与安装资源映射、开发锁、选测、夹具、启动指引和责任记录。
独立 YAML 命令复用 CLI 的退出状态和输出处理，避免缺件异常在管道中丢失诊断。

## Risks / Trade-offs

本地依赖和源码目录可能掩盖缺件。用干净副本、隔离安装和调用方检查下列条件：无 plugins/just-run 源码分类；两种入口和随版动作均能独立使用。

## Open Questions

无。

## Implementation Observations

- `9ba3f2d` 从根清单直接组合项目。源码不再有 `plugins/just-run/`；[安装映射](../../scripts/resources.ts)保留已交付的管理和服务动作路径。
- Linux x64：Node 24.18.0、26.8.2 均通过 `tests/distribution/` 下的 `root-manifest.integration.ts` 和
  `artifact-build.integration.ts`。前者在移除扩展源码的副本验证环境与命令；后者覆盖 `c9bf46c` 修复的精简版可选绑定错误输出。
- Node 26.8.2、Bun 1.4.4：完整门禁含三个点名插件共 14 项通过。独立 CLI、插件包和嵌入 Runtime 联验通过。
  从干净副本执行 `bun run release --check-version` 和 `bun run release`，0.3.0 候选首装、离线安装、受管升级和三个附件校验通过。
- 用候选单文件执行第二轮构建，`bootstrap`、`tool-actions` 和 `service-delivery` 联验通过。
  临时安装中可单独调用管理动作，两个示例引用随版服务，回环调用完成跨项目续查。手工核对 ZIP 内示例说明的本地链接。
- [依赖复查](../../docs/records/investigations/261225-review-project-boundaries.md#根项目组合后的结果)覆盖 51 份清单，仍有 22 条需进一步核实。
  职责见[开发指南](../../docs/development/guide.md#按职责定位实现)。未覆盖 Windows，未改用户安装或发布制品。
