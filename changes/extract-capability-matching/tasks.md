# Tasks

从可独立判断到搜索复用，再从仓库外核对实际交付。

## Readiness

- [x] 0.1 核对搜索决策、现有实现和随版入口，区分匹配、配置合并与搜索筛选。

## Implementation

- [x] 1.1 提供 Capabilities 的 Node 和只读动作入口，Manager 通过公开入口复用同一实现。
- [x] 1.2 补齐开发依赖、选测、随版交付、使用说明和职责决策。

## Verification

- [x] 2.1 核对独立匹配与 Manager 的同组判断、三态、错误定位及原有搜索行为。
- [x] 2.2 在仓库外复核源码生产依赖和仅复制交付插件的调用，检查离线阅读路径。
- [x] 2.3 完成正确性审查、文档、编码和测试复核，运行全量门禁与知识检查。

## Evidence

- Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。职责和依据见[独立匹配决策](../../docs/records/decisions/261227-match-capabilities-apart-from-discovery.md)。
- `node --test tests/installation/{matching,search,manager-independent}.test.ts`：14 项通过，包含三种状态和逐组依据的跨入口对照。
- 用基线 `d5133d0` 对照 1,008 组搜索：28 种条件 × 6 种状态输入 × 6 个查询范围或配置，结果与报错一致。1、64、512 个候选均只读取一次条件值。
- 源码包离线按生产锁恢复，第二个项目只加载 Capabilities 和 Contracts。`bun run boundaries plugins/capabilities --imports` 无未声明依赖。
- `bun run build <临时目录>` 和 `node tests/distribution/tool-actions.integration.ts <临时目录>` 通过。仅复制插件目录和单文件 JR，按 README 查 12 张 4K 为 `miss`，改为 6 张为 `match`，另验空声明为 `unknown`。
- 独立正确性审查通过。按 AI-Ready Docs、编码规范和 Test Design 复核后，`fcf9f8a` 在独立副本离线恢复开发依赖，`bun run gate --all` 12 项通过。`bun run decision check`、`bun run change check-all` 和 Git 空白检查通过。
- `node tests/projects/capabilities.integration.ts` 核对 54 个项目、141 个公开入口。两轮自构建、根清单重排和首装专项通过。长临时路径下根清单专项的 Bun 报告超过 1 MiB，等长目录在基线和本版分别为 1,152,319 和 1,152,334 字节，均触发原有读取限制；缩短临时路径后通过。
- `bun run release --check-version`、`bun run release <临时目录>`、`sha256sum --check --strict SHA256SUMS.txt` 通过。用本机候选的离线安装包复跑改名绑定、三态判断和 README 示例，7 处指向匹配说明的随版链接有效。未对外发布。
