# Tasks

先界定缺口，逐项核对采用事实，最后从使用者的问题反查记录。

## Readiness

- [x] 0.1 核对主线历史、已结项设计、原候选及归档集合；基线和覆盖范围见设计。

## Implementation

- [x] 1.1 逐项判定五条候选的适用范围、与已有判断的区别和当前对齐依据。
- [x] 1.2 补回审计主题中缺失的长期判断及真实前序，保留其余主题的[处置依据](design.md#恢复依据)。
- [x] 1.3 补足已有记录的理由与检索用语，同步派生索引。

## Verification

- [x] 2.1 复核判断与行为边界、主题检索和演进关系，核对原有身份及状态。
- [x] 2.2 验证决策、文档、计划及本轮文件范围。

## 验收证据

Linux x86_64，Node.js 26.8.2，Bun 1.4.4。只复跑已有工作流，不访问真实 R2 或部署服务。

| 检查 | 观察 |
| --- | --- |
| 分别运行 `node workflows/<名称>.ts`：`local`、`schema-inputs`、`declarations`、`recover`、`faults`、`structured-cli` | 全部通过。三镜头一次上传、三次生成；共享结果仍按调用方验收；恢复、停发和文件同名字段隔离符合记录。 |
| `node --test workflows/quota-usage.ts` | 13 项通过，含共享等待者退出与恢复。 |
| `node --test workflows/object-store.ts workflows/object-store-cli.ts` | 22 项通过，使用离线样本和模拟响应。 |
| 在 `plugins/system-monitor` 运行 `bun run test` | 18 项通过，含采集故障恢复、抢先清收与中断补记。 |
| `bun run decision check`、`list`、`show`、`search`、`trace` | 索引与 56 条正式来源一致，51 条有效、5 条归档。原 43 条状态、建立时间和直接关系未变；新增 13 条逐条回读，原 Generate 可追到替代记录。 |
| `bun run gate`、`bun run change check-all`、`git diff --check` | Markdown 链接、类型、结项前的 13 份计划及差异检查通过。 |

按正文逐词反查预期记录：共性和差异、外部受理、查重键、按依赖停发、回调、Generate、独立工作区、跨仓协作、标准输入、确认缓存、临时读链接、采集质量、轮转、拓扑队列、拆解与复用。15 次查询均完整返回并命中对应记录。

本机决策工具的 `publish` 同时返回 `committed: true` 与 `phase: prepared`，因此用正式正文回读、索引和关系追溯核实实际写入。
