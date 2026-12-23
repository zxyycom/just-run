# Tasks

各路径独立验收，汇合后检查契约与两仓版本。

## Readiness

- [x] 0.1 核实 JR 3057d70、内核 7c726ae 和五组小样本，确定保留在线逐次确认、队序及兼容范围。

## Implementation

- [x] 1.1 减少共享回执重复编码，验证中断、重开、清理和内容变化。JR `7bc610d`。
- [x] 1.2 缩小无效重试，核对目标池通知、竞争者失去资格、跨修订共享与释放。内核 `2a64a1a`、JR `9d81ed9`。
- [x] 1.3 减少重复找支持者和换来源的重算，核对多来源、撤回、预演与恢复。内核 `c318cc0`。
- [x] 1.4 减少同门槛求证和无关短缺排序，核对自持、诊断与旧重放。内核 `83c7d18`。

## Verification

- [x] 2.1 独立正确性审查无阻断。按编码规范明确变量含义；Test Design 补上同门槛漏连和不同门槛错连的反例；ai-ready-docs 整理[测试入口](../../docs/testing/scheduling.md)及内核契约。两仓决策检查、链接检查通过，已运行 `bun run docs`。
- [x] 2.2 [操作计数与逐次确认](resources/measurements.md)保存在 JR `ba64bf7`；JR 引用与内核 `85257ff` 一致。[长期复核入口](../../docs/development/performance.md#复核历史样本)已更新。

Linux x86-64、Node 24.18.0 / 26.8.2 分别通过以下检查；Node 26.8.2 的 `bun run gate --all` 通过 11/11。工作流另做严格类型检查。未测线上耗时或峰值内存，未构建制品或部署。

```bash
(cd vendor/scheduler-core && node --test workflows/*.ts) # 36 项
node --test tests/scheduling/{quota-usage,scheduled,recover,reorder,resource-policy}.test.ts tests/relations/*.test.ts # 83 项
```
