# Design

统一三项能力的源码和包入口。

## Context

Runtime、Metrics 单列在 packages 中，Settings 的清单与实际实现分开维护。参见[项目边界调查](../../docs/records/investigations/261225-review-project-boundaries.md)。

## Goals / Non-Goals

Runtime、Settings 和 Metrics 各有一个插件目录；应用仍可在仓库外使用原有包接口。本轮不引入新的插件格式，也不发布制品。

## Decisions

### Intended Change

按[双入口决策](../../docs/records/decisions/261225-colocate-jr-and-node-entries.md)实施：迁移源码、消费方、版本引用及开发安装配置。JR 清单按需声明能力，Node 类型和模块由包构建提供。

### Resulting Impacts

根开发入口、开发锁、选测、发布版本、使用文档和示例要跟随源码移动。安装版资源路径由交付脚本映射。

## Risks / Trade-offs

同仓解析可能掩盖缺失的依赖。用包外应用核对三项 Node 接口和类型，以实际观察结果判断是否达到验收条件。

## Open Questions

无。

## Implementation Observations

- Runtime、Metrics 和 Settings 的项目和包清单归入 `plugins/`。三份 JR 清单均从包清单读取版本；发行声明只将 Settings 与 JR 同版。
- Linux x64，Node 26.8.2、pnpm 11.9.0、Bun 1.4.4。将 `6d03165` 与内核子模块 `6f8563c` 导出到空目录。
  离线运行 `bun run setup:dev`、`bun run setup:plugin magpie mihomo system-one` 和 `bun run just-run check`，均成功。
- `node tests/service/embed-runtime.integration.ts` 和 `node --test tests/integrations/settings-package.test.ts` 通过包外 JS/TS 消费验证。
  `bun run pack:metrics` 后在独立应用离线安装压缩包，严格编译调用方，SQLite 短连接写入 11 和 31，另开连接读得 42。
- 本地运行 `bun run release --check-version`、`bun run release <新目录>` 和 `sha256sum --check --strict SHA256SUMS.txt`。
  0.3.0 的三项附件摘要通过，发行源安装、离线安装、受管升级和失败恢复通过。
- Node 24.18.0 在隔离目录安装离线候选并执行 `check`，核对根、插件和 Runtime 五页的 97 个本地链接目标，复跑 Settings 和 Metrics 消费成功。
  未在 Windows 验证，未发布。
