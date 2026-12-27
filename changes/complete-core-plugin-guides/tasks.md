# Tasks

这是[插件职责审视](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md)的首项。先建立说明基线，后续每次调整入口时随实现同步。

## Readiness

- [x] 0.1 按两类清单复核主线项目，记录缺项、现有公开入口和受最近清单选择影响的调用。区分核心插件、可选扩展和示例。

## Implementation

- [x] 1.1 补齐 Schema、Remote 的项目声明；校对各插件摘要和 README，保留可独立使用的短说明。按用途补足索引入口。
- [x] 1.2 在维护规范和现有审阅路径落实检查；在临时副本区分缺清单、空描述、缺 README 与合法空导出。

## Verification

- [x] 2.1 运行 `bun run docs` 和 `node tests/projects/capabilities.integration.ts`。核对新增清单被发现、公开入口无增减，按项目查阅时不重复。
- [x] 2.2 通过 `describe` 点查两处新增清单和既有小插件。隔离环境复跑 Schema 校验、Remote 离线示例和 Time 的 `after`；核对最近项目、全局环境和受影响的制包路径。
- [x] 2.3 运行 `bun run gate --scope projects`，记录证据和未覆盖项。全体核心插件满足要求后才将 `261227-describe-every-core-plugin` 标为已对齐。
