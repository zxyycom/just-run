# Tasks

先核对主线导入，再以独立插件验证安装和门禁是否真正隔离。

## Readiness

- [x] 0.1 核对主线构建、基准与集成测试的直接导入，确定默认清单和清单外插件。

## Implementation

- [x] 1.1 共用开发清单，按锁准备主线和点名插件；由插件自动准备必要的开发制品。
- [x] 1.2 统一类型检查与门禁的范围；未选插件提示补验，显式选择时执行其检查。

## Verification

- [x] 2.1 隔离检出验证缺包、类型错误、测试失败、未选时不阻断以及重复安装不改变主线。
- [x] 2.2 核对插件组合、主线全门禁、独立复跑与文档，交接开发决策和实测范围。

## 验收记录

Linux x86_64，Node.js 26.8.2、Bun 1.4.4、pnpm 11.9.0，在隔离检出和用户目录中验证。

- `bun run setup:dev` 后未安装 Magpie、System One 的专属依赖，`bun run gate --all` 通过 12/12，提示补验三个清单外插件。`bun run check --plugin magpie` 报缺包。向独立夹具分别注入类型错误和失败测试，未选时主线通过，点名后检查失败。
- 重复运行 `bun run setup:plugin system-one`，根包、清单和各锁文件摘要不变；手工添加的文件阻止开发制品被替换。`bun run gate --all --plugin magpie --plugin mihomo --plugin system-one --plugin pick-board` 通过 15/15。
- 三个新插件和 Metrics 的组合测试通过 86/86。公开声明扫描覆盖 30 个项目、225 个入口。按[专项验证](../../docs/testing/integrations.md#独立插件与统计库)复跑，省略 Magpie 与 Metrics 的消费项目移开原目录后能从离线安装根处理合成请求。
- 已在[开发指南](../../docs/development/guide.md#维护独立插件)说明准备和补验入口，在[决策](../../docs/records/decisions/261224-scope-plugin-development-dependencies.md)记录清单边界。Windows 实机、真实网关与 mdpeek 0.2.0 同版制品联验不在本计划的验收范围内。
