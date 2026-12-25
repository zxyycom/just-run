# Design

扩展项目集中管理。

## Context

主线模块、场景扩展和开发工具目前并排列出。目录变化容易意外改变依赖、选测和发行选择。

## Goals / Non-Goals

十四个扩展项目迁入 plugins/extensions，开发、交付和可选性仍由各自的声明决定。不改变用户安装或发布远端制品。

## Decisions

### Intended Change

按[能力归属](../../docs/records/decisions/261225-own-jr-implementation-by-capability.md)实施。一次迁移场景插件和可复用审阅、测量工具，保持项目名、包名与动作不变。

### Resulting Impacts

同步相对引用、依赖锁、开发清单、作者请求、示例和文档。按完整路径选择开发插件。

## Risks / Trade-offs

本地依赖和源码目录可能掩盖缺件。用干净副本、隔离安装和调用方检查下列条件：默认和点名安装均可恢复；场景测试、项目发现和作者命令通过，候选按声明交付。

## Open Questions

无。

## Implementation Observations

- `be37121` 迁移全部 14 个扩展项目，根清单仍按绑定区分开发用途。单独检出该提交的文件，离线准备默认依赖、运行检查和开发选测用例均通过。
- 在 `9ba3f2d` 的干净副本用 pnpm 11.9.0 离线执行 `bun run setup:dev`，再用 `bun run setup:plugin` 点名
  `extensions/magpie`、`extensions/mihomo`、`extensions/system-one`。三者的类型检查通过。
- Linux x64、Node 26.8.2、Bun 1.4.4：`bun run gate --all` 加上述三个 `--plugin`，14 项通过。
  `tests/projects/capabilities.integration.ts` 只读检查 48 个项目和 236 个公开入口；Object Store 的离线 CLI 联验 10 项通过。
- `bun run release` 在隔离目录生成候选。ZIP 没有包含扩展源码目录。用完整二次构建目录运行
  `plugins/extensions/system-one/test/consumer.integration.ts`，Magpie 的 Node 入口可导入；
  没有 Magpie、Metrics 的 System One 仍能按显式绑定及设置调用合成通道。
  仅有发行附件的目录缺少随版依赖目录，不能替代完整构建目录做这项离线加包验证。
- 开发与选测说明见[开发指南](../../docs/development/guide.md)。未连接真实厂商、云存储或 Windows 服务。
