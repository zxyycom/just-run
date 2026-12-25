# Design

准备 JR 云端发行。

## Context

本机试装和云端正式发布需要不同权限，发布时重建会使验收失效。见[长期依据](../../docs/records/decisions/261225-publish-jr-from-a-cloud-workflow.md)。

## Goals / Non-Goals

可本地准备 0.3.0 候选，在仓库工作流中预演并从标签发布同批原件。只使用隔离环境验收。

## Decisions

### Intended Change

JR 自构建请求生成独立入口、完整 ZIP、单包和摘要，工作流分开验收和发布。

### Resulting Impacts

同步源码定版和变更说明，核对锁定子模块与受管升级，旧安装单独说明。

## Risks / Trade-offs

只有标签流程的发布步骤拥有发布权限。实际云端运行、推送和标签不在本轮授权内。

## Open Questions

无。

## Implementation Observations

- [本机与云端步骤](../../docs/development/releasing.md)、[升级说明](../../docs/releases/0.3.0.md)已交接。Linux x64，Node.js 24.18.0、pnpm 11.9.0、Bun 1.4.4。`bun run gate --all --plugin system-one --plugin magpie` 通过 14 项。工作流 YAML 结构和各段 Bash 语法检查通过，错误标签 `v0.2.0` 在生成候选前停止。
- 从本地提交 `d076f9a` 浅检出两层，按锁定提交 `6f8563c` 准备调度子模块，使用离线依赖存储执行工作流的准备、构建与验收脚本。`bun run setup:dev`、`bun run gate --all`（11 项通过、1 项提示不适用）、`bun run release <新目录> v0.3.0` 成功，检出仍干净。ZIP 完整，清单和三个附件的摘要复核通过，单独复制离线包后安装、核对身份和执行 `check` 成功。
- 用 `v0.2.0` 及当时子模块构建旧发行源，在隔离的 `JR_HOME` 绑定并建立全局入口。同一源换为本次 ZIP 内容，故意移走主入口，更新失败后原锁和声明逐字一致，旧入口仍运行 0.2.0。恢复原件再更新，回执从 0.2.0 变为 0.3.0，原入口的 `check` 和 `settings --help` 成功。受管安装根的失败保护另用合成旧包验证。
- 手动预演和新标签触发分开，发布作业只消费已验收的同一制品。跨作业传递在 Linux 本地模拟，未实际运行 Windows、GitHub Actions 或发布 API，未推送或创建标签。
